import { graphemePrefixByCodePoints } from "@t3tools/shared/graphemes";

import type {
  McpServerConfig,
  McpServerProjectOverride,
  McpServerVariable,
} from "@t3tools/contracts/agentTools";
import type { ProjectId, SecretRef } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { mcpServerStartsEagerly } from "@t3tools/shared/agentTools";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import {
  ACTIVE_RUN_STATUSES,
  isActiveRun,
} from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as McpSignIn from "../../../mcpApps/McpSignIn.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, readThread, unavailable } from "../../threadAccess.ts";
import { EnvironmentToolkit } from "./tools.ts";

function cutInstructions(text: string, limit: number) {
  const kept = graphemePrefixByCodePoints(text, limit);
  return { text: kept, truncated: kept.length < text.length };
}

export function preferences(settings: ServerSettings) {
  const {
    environmentName,
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    backgroundActivity,
    sourceControlWritingStyle,
  } = settings;
  const instructions = cutInstructions(sourceControlWritingStyle.customInstructions, 4000);
  return {
    environmentName,
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    backgroundActivity: { profile: backgroundActivity.profile },
    sourceControlWritingStyle: {
      ...sourceControlWritingStyle,
      customInstructions: instructions.text,
      truncated: instructions.truncated,
    },
  };
}
type McpServerEntry = McpServerConfig | McpServerProjectOverride;

/** MCP servers as `t3_mcp_servers_read` shows them: a secret only as `{ stored }`. */
function mcpServersView(settings: ServerSettings, projectId: ProjectId | undefined) {
  const servers: { readonly [name: string]: McpServerEntry } =
    projectId === undefined
      ? settings.mcpServers
      : (settings.projectSettingsOverrides[projectId]?.mcpServers ?? {});
  const values = (variables: ReadonlyArray<McpServerVariable>) =>
    Object.fromEntries(
      variables.map((variable) => [
        variable.name,
        variable.sensitive ? { stored: variable.value !== "" } : variable.value,
      ]),
    );
  return {
    servers: Object.fromEntries(
      Object.entries(servers).map(([name, { enabled, transport }]) => [
        name,
        transport === undefined
          ? { enabled }
          : transport.type === "stdio"
            ? {
                enabled,
                command: transport.command,
                args: transport.args,
                ...(mcpServerStartsEagerly(settings, projectId, name) ? { eager: true } : {}),
                env: values(transport.env),
              }
            : {
                enabled,
                url: transport.url,
                headers: values(transport.headers),
                ...(transport.oauth === undefined
                  ? {}
                  : {
                      oauth: {
                        clientId: transport.oauth.clientId,
                        ...(transport.oauth.clientSecret === undefined
                          ? {}
                          : {
                              clientSecret: transport.oauth.clientSecret.sensitive
                                ? { stored: transport.oauth.clientSecret.value !== "" }
                                : transport.oauth.clientSecret.value,
                            }),
                      },
                    }),
              },
      ]),
    ),
  };
}

type McpValue =
  | string
  | { readonly secretRef: SecretRef; readonly prefix?: string }
  | { readonly stored: true };
interface McpServerInput {
  readonly enabled?: boolean;
  readonly command?: string;
  readonly args?: ReadonlyArray<string>;
  readonly env?: { readonly [name: string]: McpValue };
  readonly eager?: boolean;
  readonly url?: string;
  readonly headers?: { readonly [name: string]: McpValue };
  readonly oauth?: { readonly clientId: string; readonly clientSecret?: McpValue };
}
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const mcpServerConfig = Effect.fn("EnvironmentToolkit.mcpServerConfig")(function* (
  server: McpServerInput,
  existing: McpServerEntry | undefined,
  projectId: ProjectId | undefined,
) {
  if ((server.command === undefined) === (server.url === undefined)) {
    return yield* invalid("Give either `command` or `url`.");
  }
  if (server.command !== undefined && server.headers !== undefined) {
    return yield* invalid("`headers` go with `url`.");
  }
  if (
    server.url !== undefined &&
    (server.args !== undefined || server.env !== undefined || server.eager !== undefined)
  ) {
    return yield* invalid("`args`, `env` and `eager` go with `command`.");
  }
  if (server.command !== undefined && server.oauth !== undefined) {
    return yield* invalid("`oauth` goes with `url`.");
  }
  const entries = Object.entries(
    (server.command === undefined ? server.headers : server.env) ?? {},
  );
  // Keys are stored per transport (env or header), so one survives only on the same transport.
  const transport = existing?.transport;
  const sameTransport =
    transport !== undefined && (server.command !== undefined) === (transport.type === "stdio");
  const stored = new Set(
    (!sameTransport ? [] : transport.type === "stdio" ? transport.env : transport.headers).flatMap(
      (variable) => (variable.sensitive && variable.value !== "" ? [variable.name] : []),
    ),
  );
  // Checked before any secretRef is used: each one is good for a single save.
  for (const [name, value] of entries) {
    if (typeof value === "string") continue;
    if ("stored" in value && !stored.has(name)) {
      return yield* invalid(`No secret is stored for ${name}.`);
    }
    if ("secretRef" in value && projectId === undefined) {
      return yield* invalid("A `secretRef` can only be used from the thread that asked for it.");
    }
  }
  const oauthSecret = server.oauth?.clientSecret;
  const storedOAuthSecret =
    transport?.type === "http" &&
    transport.oauth?.clientSecret?.sensitive === true &&
    transport.oauth.clientSecret.value !== "";
  if (oauthSecret !== undefined && typeof oauthSecret !== "string") {
    if ("stored" in oauthSecret && !storedOAuthSecret) {
      return yield* invalid("No OAuth client secret is stored for this server.");
    }
    if ("secretRef" in oauthSecret && projectId === undefined) {
      return yield* invalid("A `secretRef` can only be used from the thread that asked for it.");
    }
  }
  const secretRequests = yield* SecretRequests.SecretRequests;
  const variables = yield* Effect.forEach(
    entries,
    ([name, value]): Effect.Effect<McpServerVariable, OrchestratorMcpFailure> =>
      typeof value === "string"
        ? Effect.succeed({ name, value, sensitive: false })
        : "stored" in value
          ? Effect.succeed({ name, value: "", sensitive: true, valueRedacted: true })
          : secretRequests.consume({ ref: value.secretRef, projectId: projectId! }).pipe(
              Effect.mapError((error) => invalid(error.message)),
              Effect.map((secret) => ({
                name,
                value: (value.prefix ?? "") + secret,
                sensitive: true,
              })),
            ),
  );
  const clientSecret =
    oauthSecret === undefined
      ? undefined
      : typeof oauthSecret === "string"
        ? { value: oauthSecret, sensitive: false }
        : "stored" in oauthSecret
          ? { value: "", sensitive: true, valueRedacted: true }
          : yield* secretRequests
              .consume({ ref: oauthSecret.secretRef, projectId: projectId! })
              .pipe(
                Effect.mapError((error) => invalid(error.message)),
                Effect.map((secret) => ({
                  value: (oauthSecret.prefix ?? "") + secret,
                  sensitive: true,
                })),
              );
  const oauth =
    server.oauth === undefined
      ? {}
      : {
          oauth: {
            clientId: server.oauth.clientId,
            ...(clientSecret === undefined ? {} : { clientSecret }),
          },
        };
  return {
    enabled: server.enabled ?? true,
    transport:
      server.command === undefined
        ? { type: "http" as const, url: server.url!, headers: variables, ...oauth }
        : {
            type: "stdio" as const,
            command: server.command,
            args: server.args ?? [],
            env: variables,
          },
  } satisfies McpServerConfig;
});

/** A project's entry: its own server, or with only `enabled`, a switch on the environment's. */
const projectServerEntry = Effect.fn("EnvironmentToolkit.projectServerEntry")(function* (
  server: McpServerInput,
  existing: McpServerProjectOverride | undefined,
  inherited: McpServerConfig | undefined,
  projectId: ProjectId | undefined,
) {
  if (server.command !== undefined || server.url !== undefined) {
    const config = yield* mcpServerConfig(server, existing, projectId);
    return server.eager === undefined ? config : { ...config, eager: server.eager };
  }
  if (
    server.args !== undefined ||
    server.env !== undefined ||
    server.headers !== undefined ||
    server.eager !== undefined
  ) {
    return yield* invalid(
      "Give `command` or `url`, or only `enabled` to switch the environment's.",
    );
  }
  if (inherited === undefined) {
    return yield* invalid("The environment has no server by that name to switch.");
  }
  return { enabled: server.enabled ?? true } satisfies McpServerProjectOverride;
});

const requireProject = Effect.fn("EnvironmentToolkit.requireProject")(function* (
  projectId: ProjectId,
) {
  const projects = yield* Project.ProjectService;
  const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(project)) return yield* invalid("The project was not found.");
});

const GB = 1e9;
const gigabytes = (bytes: number) => Math.round((bytes / GB) * 10) / 10;

const machine = Effect.gen(function* () {
  const hostResources = yield* HostResources.HostResources;
  const [snapshot, pressure] = yield* Effect.all([hostResources.read, hostResources.readPressure], {
    concurrency: "unbounded",
  });
  return {
    pressure: {
      memory: pressure.memory,
      cpu: pressure.cpu,
      io: pressure.io,
      disk: pressure.disk,
    },
    cpuCount: snapshot.cpuCount,
    cpuUsedPercent:
      snapshot.cpuUtilization === null ? null : Math.round(snapshot.cpuUtilization * 100),
    memoryAvailableGb: gigabytes(snapshot.availableMemoryBytes),
    memoryTotalGb: gigabytes(snapshot.totalMemoryBytes),
    diskFreeGb:
      snapshot.diskFreeBytes === undefined || snapshot.diskFreeBytes === null
        ? null
        : gigabytes(snapshot.diskFreeBytes),
  };
});

const access = Effect.gen(function* () {
  const context = yield* readCaller();
  const environment = yield* Environment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  if (descriptor.environmentId !== context.scope.environmentId)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential belongs to another environment.",
    });
  return { ...context, descriptor, settings: yield* Settings.ServerSettingsService };
});
export const layer = McpToolAccess.toLayer(EnvironmentToolkit, {
  t3_thread_snapshot: McpToolAccess.reads(({ threadId }) =>
    Effect.gen(function* () {
      const { settings } = yield* access;
      const { projection, shell } = yield* readThread(threadId, ["runtimeRequests", "runs"], {
        runtimeRequestStatuses: ["pending"],
        runStatuses: [...ACTIVE_RUN_STATUSES, "queued"],
      });
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      const id = projection.thread.id;
      return {
        threadId: id,
        tabId: current.threadSidebarAssignments[id] ?? null,
        priority: current.threadPriorities[id] ?? null,
        workflow: current.threadWorkflows[id] ?? null,
        action: current.threadNextActions[id] ?? null,
        due: current.threadDueDates[id] ?? null,
        target: current.threadTargets[id] ?? null,
        pending: projection.runtimeRequests
          .filter((r) => r.status === "pending")
          .map(({ id, kind }) => ({ id, kind })),
        activity: {
          updatedAt: DateTime.formatIso(shell.updatedAt),
          latestUserMessageAt: shell.latestUserMessageAt
            ? DateTime.formatIso(shell.latestUserMessageAt)
            : null,
          activeRunId: shell.activeRunId ?? projection.runs.find(isActiveRun)?.id ?? null,
          activeRuns: projection.runs.filter(isActiveRun).length,
          blockedOnThreadWait: shell.blockedOnThreadWait === true,
          queued: projection.runs.filter((r) => r.status === "queued").length,
          background: shell.pendingBackgroundTasks?.length ?? 0,
          archived: shell.archivedAt !== null,
          settled: shell.settledOverride === "settled",
          snoozedUntil: shell.snoozedUntil ? DateTime.formatIso(shell.snoozedUntil) : null,
        },
      };
    }),
  ),
  t3_dates_read: McpToolAccess.reads(({ threadId }) =>
    Effect.gen(function* () {
      const { settings } = yield* access;
      const id = (yield* readThread(threadId)).projection.thread.id;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      return {
        threadId: id,
        due: current.threadDueDates[id] ?? null,
        target: current.threadTargets[id] ?? null,
      };
    }),
  ),
  t3_dates_set: McpToolAccess.writesEnvironment(
    ({ threadId, kind, date, reason, expectedTargetDate, expectedDueDate }, check) =>
      Effect.gen(function* () {
        const { settings, scope } = yield* access;
        const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
        const update = Effect.gen(function* () {
          const id = (yield* readThread(threadId)).projection.thread.id;
          yield* check;
          let conflict = "";
          const saved = yield* settings
            .updateSettings(
              kind === "due"
                ? {
                    threadDueDates: {
                      [id]: date === null ? null : { date, manual: false, reason },
                    },
                  }
                : {
                    threadTargets: { [id]: date === null ? null : { date, manual: false, reason } },
                  },
              (snapshot) => {
                const due = snapshot.threadDueDates[id];
                if (kind === "due") {
                  if (expectedDueDate !== due?.date)
                    conflict =
                      "Read delivery first and supply its current expectedDueDate before replacing or clearing it.";
                  return !conflict;
                }
                const old = snapshot.threadTargets[id];
                if (expectedTargetDate !== undefined && expectedTargetDate !== old?.date)
                  conflict = "Target changed. Read dates and reassess.";
                else if (date && due && date > due.date)
                  conflict = "Progress cannot be scheduled after delivery.";
                else if (old && !expectedTargetDate)
                  conflict =
                    "Read dates first and supply expectedTargetDate to replace a target or clear it.";
                return !conflict;
              },
            )
            .pipe(Effect.mapError(unavailable));
          if (conflict) return yield* invalid(conflict);
          return {
            threadId: id,
            due: saved.threadDueDates[id] ?? null,
            target: saved.threadTargets[id] ?? null,
          };
        });
        return yield* scope.thread === undefined
          ? update
          : executor.withLock(scope.thread.threadId, update);
      }),
  ),
  t3_next_action_read: McpToolAccess.reads(({ threadId }) =>
    Effect.gen(function* () {
      const { settings } = yield* access;
      const id = (yield* readThread(threadId)).projection.thread.id;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      return { threadId: id, action: current.threadNextActions[id] ?? null };
    }),
  ),
  t3_next_action_set: McpToolAccess.writesEnvironment(
    ({ threadId, action, expectedUpdatedAt }, check) =>
      Effect.gen(function* () {
        const { settings, scope } = yield* access;
        const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
        const update = Effect.gen(function* () {
          const id = (yield* readThread(threadId)).projection.thread.id;
          yield* check;
          const facts = action?.facts;
          if (facts && expectedUpdatedAt === undefined)
            return yield* invalid(
              "Read the handoff first and supply expectedUpdatedAt, null if absent.",
            );
          if (facts?.customerOwed && facts.audience === "internal")
            return yield* invalid("A customer obligation needs customer audience.");
          if (
            facts?.startBy &&
            (!facts.delivery ||
              facts.startBy.slice(0, 10) > facts.delivery ||
              (facts.deadlineAt && Date.parse(facts.startBy) > Date.parse(facts.deadlineAt)))
          )
            return yield* invalid(
              "Latest safe start requires a confirmed delivery and cannot follow the deadline.",
            );
          const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
          const prior = current.threadNextActions[id];
          // Make sequential writes distinguishable even when the clock has not advanced.
          const updatedAt = DateTime.formatIso(
            DateTime.makeUnsafe(
              Math.max(
                DateTime.toEpochMillis(yield* DateTime.now),
                prior ? Date.parse(prior.updatedAt) + 1 : 0,
              ),
            ),
          );
          let matched = false;
          const saved = yield* settings
            .updateSettings(
              {
                threadNextActions: {
                  [id]: action ? { ...action, updatedAt } : null,
                },
              },
              (snapshot) => {
                const existing = snapshot.threadNextActions[id];
                matched =
                  (expectedUpdatedAt === undefined
                    ? !existing?.facts && existing?.updatedAt === prior?.updatedAt
                    : (existing?.updatedAt ?? null) === expectedUpdatedAt) &&
                  (!facts?.delivery || snapshot.threadDueDates[id]?.date === facts.delivery);
                return matched;
              },
            )
            .pipe(Effect.mapError(unavailable));
          if (!matched)
            return yield* invalid(
              "Handoff or delivery differs. Read the latest handoff and dates, reassess, then use expectedUpdatedAt. Do not retry blindly.",
            );
          return { threadId: id, action: saved.threadNextActions[id] ?? null };
        });
        return yield* scope.thread === undefined
          ? update
          : executor.withLock(scope.thread.threadId, update);
      }),
  ),
  t3_priority_read: McpToolAccess.reads(({ threadId }) =>
    Effect.gen(function* () {
      const { settings } = yield* access;
      const id = (yield* readThread(threadId)).projection.thread.id;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      return { threadId: id, priority: current.threadPriorities[id] ?? null };
    }),
  ),
  t3_priority_set: McpToolAccess.writesEnvironment(({ threadId, level, reason }, check) =>
    Effect.gen(function* () {
      const { settings, scope } = yield* access;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const update = Effect.gen(function* () {
        const id = (yield* readThread(threadId)).projection.thread.id;
        yield* check;
        const saved = yield* settings
          .updateSettings({
            threadPriorities: {
              [id]: {
                level,
                manual: false,
                reason,
              },
            },
          })
          .pipe(Effect.mapError(unavailable));
        return { threadId: id, priority: saved.threadPriorities[id] ?? null };
      });
      return yield* scope.thread === undefined
        ? update
        : executor.withLock(scope.thread.threadId, update);
    }),
  ),
  t3_workflow_read: McpToolAccess.reads(({ threadId }) =>
    Effect.gen(function* () {
      const { settings } = yield* access;
      const id = (yield* readThread(threadId)).projection.thread.id;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      return { threadId: id, workflow: current.threadWorkflows[id] ?? null };
    }),
  ),
  t3_workflow_set: McpToolAccess.writesEnvironment(
    ({ threadId, status, reason, followUpAt }, check) =>
      Effect.gen(function* () {
        const { settings, scope } = yield* access;
        const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
        const update = Effect.gen(function* () {
          const id = (yield* readThread(threadId)).projection.thread.id;
          if (
            ((status === "waiting" || status === "blocked") && !reason) ||
            (status === "meeting" && (!reason || !followUpAt)) ||
            (followUpAt && status !== "waiting" && status !== "meeting")
          )
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "Waiting and Blocked require a reason. Meeting requires a reason and followUpAt. Only Waiting and Meeting accept followUpAt.",
            });
          yield* check;
          const saved = yield* settings
            .updateSettings({
              threadWorkflows: {
                [id]: {
                  status,
                  manual: false,
                  ...(reason ? { reason } : {}),
                  ...(followUpAt ? { followUpAt } : {}),
                },
              },
            })
            .pipe(Effect.mapError(unavailable));
          return { threadId: id, workflow: saved.threadWorkflows[id] ?? null };
        });
        return yield* scope.thread === undefined
          ? update
          : executor.withLock(scope.thread.threadId, update);
      }),
  ),
  t3_sidebar_tab_read: McpToolAccess.reads(({ threadId }) =>
    Effect.gen(function* () {
      const { settings } = yield* access;
      const { projection } = yield* readThread(threadId);
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      const id = projection.thread.id;
      return { threadId: id, tabId: current.threadSidebarAssignments[id] ?? null };
    }),
  ),
  t3_sidebar_tab_set: McpToolAccess.writesEnvironment(({ threadId, tabId }, check) =>
    Effect.gen(function* () {
      const { settings, scope } = yield* access;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const update = Effect.gen(function* () {
        const { projection } = yield* readThread(threadId);
        const id = projection.thread.id;
        yield* check;
        yield* settings
          .updateSettings({ threadSidebarAssignments: { [id]: tabId } })
          .pipe(Effect.mapError(unavailable));
        return { threadId: id, tabId };
      });
      return yield* scope.thread === undefined
        ? update
        : executor.withLock(scope.thread.threadId, update);
    }),
  ),
  t3_environment_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const { descriptor, settings } = yield* access;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      return {
        environmentId: descriptor.environmentId,
        label: descriptor.label,
        serverVersion: descriptor.serverVersion,
        platform: descriptor.platform,
        preferences: preferences(current),
        machine: yield* machine,
      };
    }),
  ),
  t3_environment_preferences_update: McpToolAccess.writesEnvironment((patch, check) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const update = Effect.gen(function* () {
        // The turn may have ended, or the thread's modes changed, while this waited for the lock.
        yield* check;
        const { settings } = yield* access;
        return preferences(
          yield* settings.updateSettings(patch).pipe(Effect.mapError(unavailable)),
        );
      });
      return yield* scope.thread === undefined
        ? update
        : executor.withLock(scope.thread.threadId, update);
    }),
  ),
  t3_mcp_servers_read: McpToolAccess.reads(({ projectId }) =>
    Effect.gen(function* () {
      const { settings } = yield* access;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      if (projectId !== undefined) yield* requireProject(projectId);
      return mcpServersView(current, projectId);
    }),
  ),
  t3_mcp_server_update: McpToolAccess.writesEnvironment(({ projectId, name, server }, check) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const update = Effect.gen(function* () {
        const { caller } = yield* check;
        const { settings } = yield* access;
        const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
        if (
          server?.eager !== undefined &&
          isManagedSettingPath(settings.managedPolicy, "eagerMcpServers")
        )
          return yield* invalid("A policy sets which servers start with every session.");
        if (projectId !== undefined) {
          yield* requireProject(projectId);
          const entry =
            server === null
              ? null
              : yield* projectServerEntry(
                  server,
                  current.projectSettingsOverrides[projectId]?.mcpServers?.[name],
                  current.mcpServers[name],
                  caller?.projectId,
                );
          const saved = yield* settings
            .updateProjectMcpServer(projectId, name, entry)
            .pipe(Effect.mapError(unavailable));
          return mcpServersView(saved, projectId);
        }
        const config =
          server === null
            ? null
            : yield* mcpServerConfig(server, current.mcpServers[name], caller?.projectId);
        const saved = yield* (yield* McpSignIn.McpSignIn)
          .saveServer({ threadId: scope.thread?.threadId, name, config, eager: server?.eager })
          .pipe(
            Effect.mapError((error) =>
              error._tag === "ProviderMcpSignInError"
                ? new OrchestratorMcpFailure({ code: "orchestration_error", message: error.detail })
                : unavailable(),
            ),
          );
        return mcpServersView(saved, undefined);
      });
      return yield* scope.thread === undefined
        ? update
        : executor.withLock(scope.thread.threadId, update);
    }),
  ),
});
