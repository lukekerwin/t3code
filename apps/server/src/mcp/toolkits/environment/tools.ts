import { McpServerName } from "@t3tools/contracts/agentTools";
import {
  ThreadId,
  RuntimeRequestId,
  RunId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  SecretRef,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { HostPressureLevel } from "@t3tools/contracts/resourceTelemetry";
import {
  BackgroundActivityProfile,
  BackgroundActivityProfileSelection,
  PersonalSidebarTabId,
  AccountDate,
  ThreadDate,
  PriorityLevel,
  ThreadPriority,
  ThreadNextAction,
  NextActionInput,
  WorkflowStatus,
  WorkflowReason,
  WorkflowFollowUp,
  ThreadWorkflow,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as McpSignIn from "../../../mcpApps/McpSignIn.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const PreferenceFields = {
  environmentName: ServerSettings.fields.environmentName,
  defaultThreadEnvMode: ServerSettings.fields.defaultThreadEnvMode,
  newWorktreesStartFromOrigin: ServerSettings.fields.newWorktreesStartFromOrigin,
  enableProviderUpdateChecks: ServerSettings.fields.enableProviderUpdateChecks,
  backgroundActivity: Schema.Struct({ profile: BackgroundActivityProfileSelection }),
  sourceControlWritingStyle: Schema.Struct({
    mode: Schema.String,
    followChangeRequestTemplates: Schema.Boolean,
    customInstructions: Schema.String,
    truncated: Schema.Boolean,
  }),
};
const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerEnvironment.ServerEnvironment,
    Settings.ServerSettingsService,
    ThreadCommandExecutor.ThreadCommandExecutor,
    HostResources.HostResources,
    McpSignIn.McpSignIn,
  ],
};
const Machine = Schema.Struct({
  pressure: Schema.Struct({
    memory: HostPressureLevel,
    cpu: HostPressureLevel,
    io: HostPressureLevel,
    disk: HostPressureLevel,
  }).annotate({
    description:
      "Whether work here is stalling, by cause. `none` is fine even when busy; `elevated` slows agents; `severe` stalls or fails them.",
  }),
  cpuCount: Schema.Number,
  cpuUsedPercent: Schema.NullOr(Schema.Number),
  memoryAvailableGb: Schema.Number,
  memoryTotalGb: Schema.Number,
  diskFreeGb: Schema.NullOr(Schema.Number),
});
const EnvironmentReadTool = Tool.make("t3_environment_read", {
  ...shared,
  description:
    "Read this server's identity, preferences and current machine load. To pick the least loaded machine, read each linked environment and compare `machine`. Providers and models: `orchestrator_capabilities`.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: Schema.Struct({
    environmentId: ExecutionEnvironmentDescriptor.fields.environmentId,
    label: Schema.String,
    serverVersion: Schema.String,
    platform: ExecutionEnvironmentDescriptor.fields.platform,
    preferences: Schema.Struct(PreferenceFields),
    /** Absent from older servers. */
    machine: Schema.optionalKey(Machine),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const EnvironmentPreferencesTool = Tool.make("t3_environment_preferences_update", {
  ...shared,
  description:
    "Update environment preferences. Live full-access or default caller only. Omitted fields stay; `''` clears.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    environmentName: ServerSettingsPatch.fields.environmentName,
    defaultThreadEnvMode: ServerSettingsPatch.fields.defaultThreadEnvMode,
    newWorktreesStartFromOrigin: ServerSettingsPatch.fields.newWorktreesStartFromOrigin,
    enableProviderUpdateChecks: ServerSettingsPatch.fields.enableProviderUpdateChecks,
    backgroundActivity: Schema.optionalKey(Schema.Struct({ profile: BackgroundActivityProfile })),
    sourceControlWritingStyle: ServerSettingsPatch.fields.sourceControlWritingStyle,
  }),
  success: Schema.Struct(PreferenceFields),
}).annotate(Tool.Destructive, true);
// A secret is never a plain value: settings.json holds plain values as written.
const McpValueRead = Schema.Union([Schema.String, Schema.Struct({ stored: Schema.Boolean })]);
const McpValueWrite = Schema.Union([
  Schema.String,
  Schema.Struct({ secretRef: SecretRef, prefix: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ stored: Schema.Literal(true) }),
]);
const mcpServerFields = <Value extends Schema.Top>(value: Value) =>
  Schema.Struct({
    enabled: Schema.optionalKey(Schema.Boolean),
    command: Schema.optionalKey(TrimmedNonEmptyString),
    args: Schema.optionalKey(Schema.Array(Schema.String)),
    eager: Schema.optionalKey(Schema.Boolean),
    env: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, value)),
    url: Schema.optionalKey(TrimmedNonEmptyString),
    headers: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, value)),
    oauth: Schema.optionalKey(
      Schema.Struct({
        clientId: TrimmedNonEmptyString,
        clientSecret: Schema.optionalKey(value),
      }),
    ),
  });
const mcpShared = {
  ...shared,
  dependencies: [...shared.dependencies, SecretRequests.SecretRequests, Project.ProjectService],
};
const McpServersReadTool = Tool.make("t3_mcp_servers_read", {
  ...mcpShared,
  description:
    "List the environment's MCP servers, or with `projectId` that project's own. A secret shows as `{ stored }`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: Schema.optional(ProjectId),
  }),
  success: Schema.Struct({
    servers: Schema.Record(McpServerName, mcpServerFields(McpValueRead)),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const McpServerUpdateTool = Tool.make("t3_mcp_server_update", {
  ...mcpShared,
  description:
    "Add, replace or remove (`server: null`) an environment MCP server. Live full-access or default caller only. `command` (+ `args`, `env`) or `url` (+ `headers`, `oauth` for a client the user registered, as Google's need). `eager`: start `command` with every session, not on first use (watchers, ports). A secret is `${ENV_VAR}`, `{ secretRef, prefix? }` from `request_secret`, or `{ stored: true }` to keep one. With `projectId`, that project's; `{ enabled }` alone switches the environment's there.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: Schema.optional(ProjectId),
    name: McpServerName,
    server: Schema.NullOr(mcpServerFields(McpValueWrite)),
  }),
  success: Schema.Struct({
    servers: Schema.Record(McpServerName, mcpServerFields(McpValueRead)),
  }),
}).annotate(Tool.Destructive, true);
const sidebarTarget = {
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: Schema.optional(ThreadId),
};
const sidebarResult = Schema.Struct({
  threadId: ThreadId,
  tabId: Schema.NullOr(PersonalSidebarTabId),
});
const SidebarRead = Tool.make("t3_sidebar_tab_read", {
  ...shared,
  description:
    "Read a thread's explicit personal sidebar tab (defaults to this thread). Null follows the client's project defaults. Tabs are builds, issues and communication. Local choices sync when the sidebar connects.",
  parameters: Schema.Struct(sidebarTarget),
  success: sidebarResult,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const SidebarSet = Tool.make("t3_sidebar_tab_set", {
  ...shared,
  description:
    "Assign a thread (defaults to this thread) to Builds, Issues or Communication on this environment's clients. Null restores the project default. Does not enable tabs or change project settings.",
  parameters: Schema.Struct({ ...sidebarTarget, tabId: Schema.NullOr(PersonalSidebarTabId) }),
  success: sidebarResult,
}).annotate(Tool.Destructive, true);
const datesResult = Schema.Struct({
  threadId: ThreadId,
  due: Schema.NullOr(ThreadDate),
  target: Schema.NullOr(ThreadDate),
});
export const EnvironmentToolkit = Toolkit.make(
  Tool.make("t3_thread_snapshot", {
    ...shared,
    description:
      "Read this or another thread's sidebar fields, pending IDs and activity in one call. No messages. Use t3_thread_read for evidence and t3_pending_request read for user_input. Refresh before writes. Settings and activity may change independently.",
    parameters: Schema.Struct(sidebarTarget),
    success: Schema.Struct({
      ...datesResult.fields,
      tabId: Schema.NullOr(PersonalSidebarTabId),
      priority: Schema.NullOr(ThreadPriority),
      workflow: Schema.NullOr(ThreadWorkflow),
      action: Schema.NullOr(ThreadNextAction),
      pending: Schema.Array(Schema.Struct({ id: RuntimeRequestId, kind: Schema.String })),
      activity: Schema.Struct({
        updatedAt: IsoDateTime,
        latestUserMessageAt: Schema.NullOr(IsoDateTime),
        activeRunId: Schema.NullOr(RunId),
        activeRuns: NonNegativeInt,
        blockedOnThreadWait: Schema.Boolean,
        queued: NonNegativeInt,
        background: NonNegativeInt,
        archived: Schema.Boolean,
        settled: Schema.Boolean,
        snoozedUntil: Schema.NullOr(IsoDateTime),
      }),
    }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_dates_read", {
    ...shared,
    description:
      "Read delivery due date and next progress target, sources and who last set them. Follow-ups use t3_workflow_read.",
    parameters: Schema.Struct(sidebarTarget),
    success: datesResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_dates_set", {
    ...shared,
    description:
      "Update even hand-set dates as milestones or verified commitments change. Read first. For replacements and clears supply the saved date as expectedDueDate for due or expectedTargetDate for target. Omit on creation. Use YYYY-MM-DD or null to clear a finished target or verified retired deadline. Cite the source in reason. Never defer for age alone. Recheck target and handoff facts after delivery changes. Returns actual saved dates.",
    parameters: Schema.Struct({
      ...sidebarTarget,
      kind: Schema.Literals(["due", "target"]),
      date: Schema.NullOr(AccountDate),
      expectedTargetDate: Schema.optionalKey(AccountDate),
      expectedDueDate: Schema.optionalKey(AccountDate),
      reason: WorkflowReason,
    }),
    success: datesResult,
  }).annotate(Tool.Destructive, true),
  Tool.make("t3_next_action_read", {
    ...shared,
    description:
      "Read the saved handoff, effort, optional ranking facts and updatedAt for this or another thread. Check for newer user messages before relying on it.",
    parameters: Schema.Struct(sidebarTarget),
    success: Schema.Struct({ threadId: ThreadId, action: Schema.NullOr(ThreadNextAction) }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_next_action_set", {
    ...shared,
    description:
      "Set one concrete next action for the user, verb first, aim for 45 characters or fewer (100 max). Put extra context or conditions in optional action.detail (one line, 240 max, shown on hover). Omit sensitive details. Estimate user minutes only, under-2 for a quick win, null effort if uncertain. Read first. Pass expectedUpdatedAt (null if absent), required for facts or replacing them. Set action to null to clear. Optional facts describe this step only. customerOwed means an outstanding customer obligation. unblock releases independent work, close resolves the task. Cite brief evidence. deadlineAt is an explicit timed commitment. delivery must match the saved confirmed due date. startBy requires delivery and a supported latest safe start. Use ISO timestamps with offsets. Never infer from targets.",
    parameters: Schema.Struct({
      ...sidebarTarget,
      expectedUpdatedAt: Schema.optionalKey(Schema.NullOr(WorkflowFollowUp)),
      action: Schema.NullOr(NextActionInput),
    }),
    success: Schema.Struct({ threadId: ThreadId, action: Schema.NullOr(ThreadNextAction) }),
  }).annotate(Tool.Destructive, true),
  Tool.make("t3_priority_read", {
    ...shared,
    description:
      "Read this or another thread’s priority, reason and whether it was set by hand. Null sorts as P2.",
    parameters: Schema.Struct(sidebarTarget),
    success: Schema.Struct({ threadId: ThreadId, priority: Schema.NullOr(ThreadPriority) }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_priority_set", {
    ...shared,
    description:
      "Rank this or another thread with a short reason. P0 urgent, P1 high, P2 normal, P3 low. Returns the saved priority. Can replace a hand-set priority. Leave pins intact.",
    parameters: Schema.Struct({ ...sidebarTarget, level: PriorityLevel, reason: WorkflowReason }),
    success: Schema.Struct({ threadId: ThreadId, priority: Schema.NullOr(ThreadPriority) }),
  }).annotate(Tool.Destructive, true),
  Tool.make("t3_workflow_read", {
    ...shared,
    description:
      "Read saved workflow status for this or another thread. Null means automatic runtime display. Reassess hand-set choices when evidence changes.",
    parameters: Schema.Struct(sidebarTarget),
    success: Schema.Struct({ threadId: ThreadId, workflow: Schema.NullOr(ThreadWorkflow) }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_workflow_set", {
    ...shared,
    description:
      "Set work status on this or another thread, separate from runtime and settling. Use pr-review only when peer approval is the sole remaining dependency on a linked PR. Use review for the user’s own review. Use send only for a prepared message the user must personally send. It grants no permission to send. Waiting and blocked require a short reason. For meeting use a short reason and set followUpAt to the specific meeting start. Waiting also accepts followUpAt (ISO timestamp with timezone). Update even hand-set status when the work changes. Verify the saved choice and preserve explicit holds.",
    parameters: Schema.Struct({
      ...sidebarTarget,
      status: WorkflowStatus,
      reason: Schema.optional(WorkflowReason),
      followUpAt: Schema.optional(WorkflowFollowUp),
    }),
    success: Schema.Struct({ threadId: ThreadId, workflow: Schema.NullOr(ThreadWorkflow) }),
  }).annotate(Tool.Destructive, true),
  SidebarRead,
  SidebarSet,
  EnvironmentReadTool,
  EnvironmentPreferencesTool,
  McpServersReadTool,
  McpServerUpdateTool,
);
