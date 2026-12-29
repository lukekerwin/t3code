import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  SecretRef,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as McpSignIn from "../../../mcpApps/McpSignIn.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as NativeTelemetryClient from "../../../resourceTelemetry/NativeTelemetryClient.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpSignInNotices from "../../McpSignInNotices.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "./handlers.ts";
import { EnvironmentToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:preferences");
const threadId = ThreadId.make("thread:preferences");
const projectId = ProjectId.make("project:preferences");
const runId = RunId.make("run:preferences");

const seedState = Layer.effectDiscard(
  Effect.gen(function* () {
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    yield* projectStore.apply({
      sequence: 1,
      eventId: EventId.make("seed:project:preferences"),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: "2026-10-18T00:00:00.000Z",
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: "Preferences",
        workspaceRoot: "/workspace/preferences",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-10-18T00:00:00.000Z",
        updatedAt: "2026-10-18T00:00:00.000Z",
      },
    });
    const eventSink = yield* EventSink.EventSinkV2;
    const shell = { ...liveThreadShell(threadId), projectId };
    const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
      {
        id: EventId.make("seed:thread:preferences"),
        type: "thread.created",
        threadId,
        occurredAt: DateTime.makeUnsafe(0),
        payload: idleThreadProjection(shell).thread,
      },
      {
        id: EventId.make("seed:run:preferences"),
        type: "run.created",
        threadId,
        runId,
        occurredAt: DateTime.makeUnsafe(0),
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId: ProviderInstanceId.make("codex"),
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          providerThreadId: null,
          userMessageId: MessageId.make("msg:preferences:1"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "running",
          requestedAt: DateTime.makeUnsafe(0),
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
    ];
    yield* eventSink.write({ events });
  }),
);

const layerEnvironment = (
  overrides: {
    readonly consumeSecret?: SecretRequests.SecretRequests["Service"]["consume"];
    readonly settings?: Partial<ServerSettings>;
  } = {},
) => {
  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-mcp-environment-",
    name: "mcp-environment",
    environmentDescriptor: {
      environmentId,
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
    ...(overrides.settings === undefined ? {} : { settings: overrides.settings }),
  });
  const layerSupport = seedState.pipe(Layer.provideMerge(layerBase));
  const layerSecrets =
    overrides.consumeSecret === undefined
      ? layerSupport
      : Layer.effect(
          SecretRequests.SecretRequests,
          Effect.map(SecretRequests.SecretRequests, (real) =>
            SecretRequests.SecretRequests.of({
              ...real,
              consume: overrides.consumeSecret!,
            }),
          ),
        ).pipe(Layer.provideMerge(layerSupport));
  const layerSignIn = Layer.merge(
    layerSecrets,
    Layer.fresh(McpSignIn.layer).pipe(
      Layer.provide(McpSignInNotices.layer),
      Layer.provide(McpProviderSessions.layer),
      Layer.provide(layerSecrets),
    ),
  );

  return McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerSignIn,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId,
          requestNamespace: "provider:preferences",
          thread: {
            threadId,
            providerSessionId: "provider:preferences",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
        }),
        HostResources.layer.pipe(
          Layer.provide(NativeTelemetryClient.layerTest()),
          Layer.provide(layerSignIn),
        ),
      ),
    ),
  );
};

it.effect("t3_mcp_server_update saves a secretRef as a secret and never shows it back", () => {
  const ref = SecretRef.make("secret-ref:linear");
  const clientRef = SecretRef.make("secret-ref:linear-client");
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", {
        name: "linear",
        server: {
          url: "https://mcp.linear.app/mcp",
          headers: {
            Authorization: { secretRef: ref, prefix: "Bearer " },
            "X-Team": "${LINEAR_TEAM}",
          },
          oauth: { clientId: "lin-client", clientSecret: { secretRef: clientRef } },
        },
      })
      .pipe(Stream.unwrap, Stream.runCollect);

    expect(result.at(-1)?.result).toEqual({
      servers: {
        linear: {
          enabled: true,
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: { stored: true }, "X-Team": "${LINEAR_TEAM}" },
          oauth: { clientId: "lin-client", clientSecret: { stored: true } },
        },
      },
    });
    const saved = yield* settings.getSettings;
    expect(saved.mcpServers).toEqual({
      linear: {
        enabled: true,
        transport: {
          type: "http",
          url: "https://mcp.linear.app/mcp",
          headers: [
            { name: "Authorization", value: "Bearer lin-secret", sensitive: true },
            { name: "X-Team", value: "${LINEAR_TEAM}", sensitive: false },
          ],
          oauth: {
            clientId: "lin-client",
            clientSecret: { value: "client-secret", sensitive: true },
          },
        },
      },
    });
  }).pipe(
    Effect.provide(
      layerEnvironment({
        consumeSecret: (input) =>
          input.ref === ref
            ? Effect.succeed("lin-secret")
            : input.ref === clientRef
              ? Effect.succeed("client-secret")
              : Effect.die("unexpected secretRef"),
      }),
    ),
  );
});

it.effect("t3_mcp_server_update refuses to keep a secret across a change of transport", () => {
  const existing = {
    enabled: true,
    transport: {
      type: "http" as const,
      url: "https://mcp.linear.app/mcp",
      headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
    },
  };
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", {
        name: "linear",
        server: { command: "linear-mcp", env: { Authorization: { stored: true } } },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(result.at(-1)?.result).toMatchObject({ code: "invalid_request" });
    expect((yield* settings.getSettings).mcpServers.linear).toEqual(existing);
  }).pipe(
    Effect.provide(
      layerEnvironment({
        settings: {
          mcpServers: { linear: existing },
        },
      }),
    ),
  );
});

it.effect("t3_mcp_server_update with projectId switches the environment's server there", () => {
  const linear = {
    enabled: true,
    transport: {
      type: "http" as const,
      url: "https://mcp.linear.app/mcp",
      headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
    },
  };
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", { projectId, name: "docs", server: { enabled: false } })
      .pipe(Stream.unwrap, Stream.runCollect);

    const saved = yield* settings.getSettings;
    expect(saved.projectSettingsOverrides[projectId]?.mcpServers).toEqual({
      linear,
      docs: { enabled: false },
    });
    expect(result.at(-1)?.result).toEqual({
      servers: {
        linear: {
          enabled: true,
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: { stored: true } },
        },
        docs: { enabled: false },
      },
    });
  }).pipe(
    Effect.provide(
      layerEnvironment({
        settings: {
          mcpServers: {
            docs: {
              enabled: true,
              transport: { type: "stdio", command: "docs-mcp", args: [], env: [] },
            },
          },
          projectSettingsOverrides: {
            [projectId]: { defaultAutoPull: false, mcpServers: { linear } },
          },
        },
      }),
    ),
  );
});

it.effect("t3_mcp_server_update sets how a command server starts, in its own scope", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const update = Effect.fnUntraced(function* (input: {
      readonly projectId?: typeof projectId;
      readonly server: { readonly command: string; readonly eager?: boolean };
    }) {
      const result = yield* toolkit
        .handle("t3_mcp_server_update", { name: "watcher", ...input })
        .pipe(Stream.unwrap, Stream.runCollect);
      return result.at(-1)?.result;
    });
    expect(yield* update({ server: { command: "watch", eager: true } })).toMatchObject({
      servers: { watcher: { command: "watch", eager: true } },
    });
    yield* update({ projectId, server: { command: "own", eager: false } });
    // Left out, the project's choice stays.
    yield* update({ projectId, server: { command: "own-2" } });
    const saved = yield* settings.getSettings;
    expect(saved.eagerMcpServers).toEqual(["watcher"]);
    expect(saved.projectSettingsOverrides[projectId]?.mcpServers?.watcher).toMatchObject({
      transport: { command: "own-2" },
      eager: false,
    });
  }).pipe(Effect.provide(layerEnvironment())),
);

it("preferences cuts writing-style instructions at a whole grapheme", () => {
  const view = (customInstructions: string) =>
    EnvironmentHandlers.preferences({
      ...DEFAULT_SERVER_SETTINGS,
      sourceControlWritingStyle: {
        ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle,
        customInstructions,
      },
    }).sourceControlWritingStyle;

  expect(view(`${"a".repeat(3999)}🇺🇸`)).toMatchObject({
    customInstructions: "a".repeat(3999),
    truncated: true,
  });
  expect(view(`${"a".repeat(3999)}ကါ`)).toMatchObject({
    customInstructions: "a".repeat(3999),
    truncated: true,
  });
});

it.effect("sidebar tools read the caller, move it, and protect resets from stale imports", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const read = toolkit.handle("t3_sidebar_tab_read", {}).pipe(Stream.unwrap, Stream.runCollect);
    expect((yield* read).at(-1)?.result).toEqual({ threadId, tabId: "builds" });
    for (const tabId of ["communication", "issues", null] as const) {
      const result = yield* toolkit
        .handle("t3_sidebar_tab_set", { threadId, tabId })
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(result.at(-1)?.result).toEqual({ threadId, tabId });
      yield* settings.updateSettings({
        importThreadSidebarAssignments: { [threadId]: "builds", other: "issues" },
      });
      expect((yield* read).at(-1)?.result).toEqual({ threadId, tabId });
      expect((yield* settings.getSettings).threadSidebarAssignments.other).toBe("issues");
    }
  }).pipe(
    Effect.provide(
      layerEnvironment({ settings: { threadSidebarAssignments: { [threadId]: "builds" } } }),
    ),
  ),
);

it.effect("replaces manual statuses during agent updates and removes stale reasons on reset", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const set = () =>
      toolkit
        .handle("t3_workflow_set", { status: "review" })
        .pipe(Stream.unwrap, Stream.runCollect);
    const meeting = {
      status: "meeting",
      reason: "Discuss scope",
      followUpAt: "2026-12-22T15:00:00-05:00",
    } as const;
    expect(
      (yield* toolkit.handle("t3_workflow_set", meeting).pipe(Stream.unwrap, Stream.runCollect)).at(
        -1,
      )?.result,
    ).toEqual({ threadId, workflow: { ...meeting, manual: false } });
    const manual = { status: "blocked", reason: "Missing access", manual: true } as const;
    yield* settings.updateSettings({ threadWorkflows: { [threadId]: manual } });
    expect((yield* set()).at(-1)?.result).toEqual({
      threadId,
      workflow: { status: "review", manual: false },
    });
    yield* settings.updateSettings({ threadWorkflows: { [threadId]: null } });
    expect(
      (yield* toolkit
        .handle("t3_workflow_set", { status: "pr-review", reason: "PR #12" })
        .pipe(Stream.unwrap, Stream.runCollect)).at(-1)?.result,
    ).toEqual({ threadId, workflow: { status: "pr-review", manual: false, reason: "PR #12" } });
    expect(
      (yield* toolkit
        .handle("t3_workflow_set", { status: "send" })
        .pipe(Stream.unwrap, Stream.runCollect)).at(-1)?.result,
    ).toEqual({ threadId, workflow: { status: "send", manual: false } });
    yield* set();
    expect(
      (yield* toolkit.handle("t3_workflow_read", {}).pipe(Stream.unwrap, Stream.runCollect)).at(-1)
        ?.result,
    ).toEqual({ threadId, workflow: { status: "review", manual: false } });
  }).pipe(Effect.provide(layerEnvironment({}))),
);

it.effect("agents can lower a manual P0 without resetting priority or changing workflow", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const set = () =>
      toolkit
        .handle("t3_priority_set", { level: "P2", reason: "Launch complete" })
        .pipe(Stream.unwrap, Stream.runCollect);
    const manual = { level: "P0", manual: true } as const;
    yield* settings.updateSettings({
      threadPriorities: { [threadId]: manual },
      threadWorkflows: { [threadId]: { status: "input", manual: true } },
    });
    expect((yield* set()).at(-1)?.result).toEqual({
      threadId,
      priority: { level: "P2", manual: false, reason: "Launch complete" },
    });
    expect(
      (yield* toolkit
        .handle("t3_priority_read", { threadId })
        .pipe(Stream.unwrap, Stream.runCollect)).at(-1)?.result,
    ).toEqual({ threadId, priority: { level: "P2", manual: false, reason: "Launch complete" } });
    expect((yield* settings.getSettings).threadWorkflows[threadId]?.status).toBe("input");
  }).pipe(Effect.provide(layerEnvironment({}))),
);

it.effect("agents can replace manual dates with fresh reads and stale changes fail", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const set = (date: string, kind: "due" | "target") =>
      toolkit
        .handle("t3_dates_set", { date, kind, reason: "Client commitment" })
        .pipe(Stream.unwrap, Stream.runCollect);
    yield* set("2026-12-22", "due");
    yield* set("2026-12-23", "due").pipe(Effect.exit);
    yield* set("2026-12-20", "target");
    expect((yield* settings.getSettings).threadDueDates[threadId]?.date).toBe("2026-12-22");
    const revise = (date: string | null, expectedTargetDate: string) =>
      toolkit
        .handle("t3_dates_set", {
          date,
          expectedTargetDate,
          kind: "target",
          reason: "New milestone",
        })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.exit);
    yield* revise("2026-12-22", "2026-12-20");
    expect((yield* settings.getSettings).threadTargets[threadId]?.date).toBe("2026-12-22");
    yield* revise(null, "2026-12-20");
    yield* revise("2026-12-23", "2026-12-22");
    expect((yield* settings.getSettings).threadTargets[threadId]?.date).toBe("2026-12-22");
    yield* revise(null, "2026-12-22");
    expect((yield* settings.getSettings).threadTargets[threadId]).toBeUndefined();
    const manual = { manual: true, date: "2026-12-19" };
    yield* settings.updateSettings({
      threadTargets: { [threadId]: manual },
      threadDueDates: { [threadId]: manual },
    });
    const due = (date: string | null, expectedDueDate: string) =>
      toolkit
        .handle("t3_dates_set", { date, expectedDueDate, kind: "due", reason: "Client commitment" })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.exit);
    yield* due("2026-12-21", "2026-12-19");
    yield* due(null, "2026-12-19");
    yield* revise("2026-12-20", "2026-12-19");
    expect(
      (yield* toolkit
        .handle("t3_dates_read", { threadId })
        .pipe(Stream.unwrap, Stream.runCollect)).at(-1)?.result,
    ).toEqual({
      threadId,
      due: { date: "2026-12-21", manual: false, reason: "Client commitment" },
      target: { date: "2026-12-20", manual: false, reason: "New milestone" },
    });
    yield* due(null, "2026-12-21");
    expect((yield* settings.getSettings).threadDueDates[threadId]).toBeUndefined();
  }).pipe(Effect.provide(layerEnvironment({}))),
);

it.effect("sets, revises and clears a thread handoff independently of workflow", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const set = (action: { text: string; effort: "under-2" | null } | null) =>
      toolkit.handle("t3_next_action_set", { action }).pipe(Stream.unwrap, Stream.runCollect);
    const read = () =>
      toolkit.handle("t3_next_action_read", {}).pipe(Stream.unwrap, Stream.runCollect);
    expect((yield* read()).at(-1)?.result).toEqual({ threadId, action: null });
    yield* set({ text: "Pick a time", effort: "under-2" });
    expect((yield* read()).at(-1)?.result).toMatchObject({
      threadId,
      action: { text: "Pick a time", effort: "under-2" },
    });
    yield* set({ text: "Review the rollout plan", effort: null });
    expect((yield* read()).at(-1)?.result).toMatchObject({
      threadId,
      action: { text: "Review the rollout plan", effort: null },
    });
    yield* set(null);
    expect((yield* read()).at(-1)?.result).toEqual({ threadId, action: null });
  }).pipe(Effect.provide(layerEnvironment({}))),
);

it.effect(
  "guards handoff evidence against stale writers, mismatched delivery and legacy overwrites",
  () =>
    Effect.gen(function* () {
      const toolkit = yield* EnvironmentToolkit;
      const facts = {
        audience: "customer",
        customerOwed: true,
        outcome: "unblock",
        evidence: "Customer requested a launch check",
      } as const;
      const action = {
        text: "Approve a test",
        detail: "Run the small batch before the full suite.",
        effort: "under-2" as const,
        facts,
      };
      const set = (
        expectedUpdatedAt: string | null,
        next:
          | (typeof action & { facts: typeof facts & { delivery?: string; startBy?: string } })
          | null,
      ) =>
        toolkit.handle("t3_next_action_set", { action: next, expectedUpdatedAt }).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((rows) => rows.at(-1)?.result),
        );
      const read = () =>
        toolkit.handle("t3_next_action_read", {}).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((rows) => rows.at(-1)?.result),
        );
      const conflict = { code: "invalid_request" };
      expect(
        yield* set(null, { ...action, facts: { ...facts, startBy: "2026-12-25T15:00Z" } }),
      ).toMatchObject(conflict);
      expect(
        yield* set(null, { ...action, facts: { ...facts, delivery: "2026-12-30" } }),
      ).toMatchObject(conflict);
      yield* toolkit
        .handle("t3_dates_set", { date: "2026-12-30", kind: "due", reason: "Verified delivery" })
        .pipe(Stream.unwrap, Stream.runCollect);
      const launch = {
        ...action,
        facts: { ...facts, delivery: "2026-12-30", startBy: "2026-12-29T13:00:00-05:00" },
      };
      expect(yield* set(null, launch)).toMatchObject({ action: launch });
      const first = yield* read();
      if (!first || !("action" in first) || !first.action) throw new Error("missing handoff");
      const stamp = first.action.updatedAt;
      expect(yield* set(null, null)).toMatchObject(conflict);
      expect(yield* set(stamp, { ...action, text: "Review the test" })).toMatchObject({
        action: { text: "Review the test" },
      });
      expect(yield* set(stamp, action)).toMatchObject(conflict);
      const legacy = yield* toolkit
        .handle("t3_next_action_set", { action: null })
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(legacy.at(-1)?.result).toMatchObject(conflict);
      const last = yield* read();
      if (!last || !("action" in last) || !last.action) throw new Error("lost handoff");
      expect(last.action.facts).toEqual(facts);
      expect(yield* set(last.action.updatedAt, null)).toMatchObject({ action: null });
    }).pipe(Effect.provide(layerEnvironment({}))),
);
