import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadNextAction, ThreadWorkflow, SidebarTab } from "@t3tools/contracts/settings";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import { create } from "zustand";
import type { SidebarProjectSnapshot } from "./sidebarProjectGrouping";
import type { SidebarThreadSummary } from "./types";

export const DEFAULT_SIDEBAR_TABS: ReadonlyArray<SidebarTab> = [
  { id: "builds", name: "Builds", folders: ["~/Projects/Clients"], pickOnly: true },
  { id: "issues", name: "Issues", folders: ["~/Projects/Clients"], pickOnly: false },
  { id: "communication", name: "Communication", folders: [], pickOnly: false },
];

// Session only. A previous visit to Issues must never scope a new day's queue.
export const useQueueType = create<{ id: string | null }>(() => ({ id: null }));

function expandTabFolder(folder: string, homeDirectory: string | undefined): string | null {
  const trimmed = folder.trim();
  if (trimmed === "") return null;
  if (trimmed === "~" || trimmed.startsWith("~/")) {
    return homeDirectory ? `${homeDirectory}${trimmed.slice(1)}` : null;
  }
  return trimmed;
}

export interface ProjectTabs {
  /** Where the project's threads go unless a thread picks another tab. */
  readonly homeTabId: string;
  /** Tabs a thread in this project can pick, in tab order; more than one shows the picker. */
  readonly choiceTabIds: ReadonlyArray<string>;
}

/**
 * A project's home tab is its override, else the first non-pick-only tab whose folders hold
 * it, else the last tab. Its choices are its home plus every tab whose folders hold it.
 */
export function resolveProjectTabs(input: {
  readonly tabs: ReadonlyArray<SidebarTab>;
  readonly overrides: Readonly<Record<string, string>>;
  /** Group key and member `${environmentId}:${projectId}` keys; the first valid override wins. */
  readonly projectKeys: ReadonlyArray<string>;
  readonly workspaceRoot: string;
  readonly homeDirectory: string | undefined;
}): ProjectTabs | null {
  const { tabs } = input;
  const lastTab = tabs.at(-1);
  if (!lastTab) return null;
  const matching = tabs.filter((tab) =>
    tab.folders.some((folder) => {
      const root = expandTabFolder(folder, input.homeDirectory);
      return root !== null && isSameOrInsideProjectPath(root, input.workspaceRoot);
    }),
  );
  const override = input.projectKeys
    .map((key) => input.overrides[key])
    .find((tabId) => tabId !== undefined && tabs.some((tab) => tab.id === tabId));
  const homeTabId = override ?? matching.find((tab) => !tab.pickOnly)?.id ?? lastTab.id;
  const choices = new Set([...matching.map((tab) => tab.id), homeTabId]);
  return { homeTabId, choiceTabIds: tabs.map((tab) => tab.id).filter((id) => choices.has(id)) };
}

/** A thread's tab: the one it picked, while that tab exists, else its project's home tab. */
export function resolveThreadTabId(
  tabs: ReadonlyArray<SidebarTab>,
  threadTabs: Readonly<Record<string, string>>,
  threadKey: string,
  projectTabs: ProjectTabs,
  assignment?: string | null,
): string {
  const picked = assignment === undefined ? threadTabs[threadKey] : assignment;
  return picked !== undefined && picked !== null && tabs.some((tab) => tab.id === picked)
    ? picked
    : projectTabs.homeTabId;
}

export interface SidebarTabAssignment {
  readonly projectTabsByGroupKey: ReadonlyMap<string, ProjectTabs>;
  /** Keyed by `${environmentId}:${projectId}`. */
  readonly projectTabsByMemberKey: ReadonlyMap<string, ProjectTabs>;
}

export function assignSidebarTabs(input: {
  readonly tabs: ReadonlyArray<SidebarTab>;
  readonly overrides: Readonly<Record<string, string>>;
  readonly groups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly homeDirectoryFor: (environmentId: EnvironmentId) => string | undefined;
}): SidebarTabAssignment {
  const projectTabsByGroupKey = new Map<string, ProjectTabs>();
  const projectTabsByMemberKey = new Map<string, ProjectTabs>();
  for (const group of input.groups) {
    const memberKeys = group.memberProjectRefs.map(
      (ref) => `${ref.environmentId}:${ref.projectId}`,
    );
    const projectTabs = resolveProjectTabs({
      tabs: input.tabs,
      overrides: input.overrides,
      projectKeys: [group.projectKey, ...memberKeys],
      workspaceRoot: group.workspaceRoot,
      homeDirectory: input.homeDirectoryFor(group.environmentId),
    });
    if (projectTabs === null) continue;
    projectTabsByGroupKey.set(group.projectKey, projectTabs);
    for (const key of memberKeys) projectTabsByMemberKey.set(key, projectTabs);
  }
  return { projectTabsByGroupKey, projectTabsByMemberKey };
}

export type WorkView = "working" | "done" | "send" | "actionable" | "waiting" | "all";
export type WorkFilter = "actionable" | "send" | "open" | "waiting" | "all" | "quick";
export const effortLabels = {
  "under-2": "<2m",
  "2-5": "2–5m",
  "5-15": "5–15m",
  "15-30": "15–30m",
  "30+": "30m+",
} as const;
export function currentNextAction(
  thread: Pick<SidebarThreadSummary, "latestUserMessageAt">,
  action: ThreadNextAction | null | undefined,
  view: WorkView,
) {
  if (
    !action ||
    (view !== "actionable" && view !== "send") ||
    (thread.latestUserMessageAt &&
      Date.parse(thread.latestUserMessageAt) > Date.parse(action.updatedAt))
  )
    return null;
  return action;
}
export function matchesWorkFilter(filter: WorkFilter, view: WorkView | undefined, quick: boolean) {
  const actionable = view === "actionable" || view === "send";
  if (filter === "actionable") return actionable;
  if (filter === "quick") return actionable && quick;
  if (filter === "open") return view !== undefined && view !== "all";
  return filter === "all" || view === filter;
}

// Only infer ownership for PRs created here. A link alone may be someone else's review request.
export function effectiveWorkflow(
  thread: Pick<SidebarThreadSummary, "pullRequests">,
  saved: ThreadWorkflow | null | undefined,
): ThreadWorkflow | null | undefined {
  if (saved && (saved.manual || saved.status !== "pr-review")) return saved;
  let waiting = false;
  let finished = false;
  let open = false;
  for (const link of thread.pullRequests) {
    if (link.source === "stack-dismissed" || (!saved && link.source !== "created")) continue;
    const pr = link.snapshot;
    if (!pr) continue;
    if (pr.state !== "open") {
      finished = true;
      continue;
    }
    open = true;
    if (
      pr.isDraft ||
      pr.checksState === "failing" ||
      pr.reviewDecision === "changes-requested" ||
      pr.mergeability === "conflicting" ||
      pr.rebaseRequired ||
      (pr.reviewDecision === "approved" && pr.checksState !== "pending")
    ) {
      if (pr.isDraft && !saved) return saved;
      return { status: "review", manual: false };
    }
    if (pr.reviewDecision === "review-required") waiting = true;
  }
  if (waiting) return saved ?? { status: "pr-review", manual: false };
  if (saved && finished && !open) return { status: "review", manual: false };
  return saved;
}

export function threadWorkView(
  thread: SidebarThreadSummary,
  lastVisitedAt: string | null | undefined,
  now: string,
  workflow?: ThreadWorkflow | null,
): { view: WorkView; attention: boolean } {
  const hidden = { view: "all", attention: false } as const;
  if (
    thread.settledOverride === "settled" ||
    thread.archivedAt !== null ||
    effectiveSnoozed(thread, { now })
  )
    return hidden;
  const row = { ...thread, lastVisitedAt };
  const status = resolveThreadListRowStatus(row);
  if (status === "waiting") return { view: "waiting", attention: false };
  if (status !== "ready") {
    if (
      status === "working" ||
      status === "preparing" ||
      status === "offline" ||
      status === "connecting" ||
      status === "reconnecting"
    )
      return { view: "working", attention: false };
    return { view: "actionable", attention: true };
  }
  if (workflow?.status === "done" || workflow?.status === "working")
    return { view: workflow.status, attention: false };
  const attention = workflow ? workflowNeedsAttention(workflow, now) : hasUnseenCompletion(row);
  if (
    !attention &&
    (workflow?.status === "meeting" ||
      workflow?.status === "waiting" ||
      workflow?.status === "pr-review")
  )
    return { view: "waiting", attention: false };
  return { view: workflow?.status === "send" ? "send" : "actionable", attention };
}

/** Matches the sidebar's own "needs you" dot: a question, approval, failure, or unseen result. */
export function threadNeedsAttention(
  thread: SidebarThreadSummary,
  lastVisitedAt: string | null | undefined,
  now: string,
  workflow?: ThreadWorkflow | null,
): boolean {
  return threadWorkView(thread, lastVisitedAt, now, effectiveWorkflow(thread, workflow)).attention;
}

/** Narrows a project scope (null = every project) to the projects in one tab. */
export function intersectTabScope(
  scope: ReadonlySet<string> | null,
  tabKeys: ReadonlySet<string> | null,
): ReadonlySet<string> | null {
  if (tabKeys === null) return scope;
  if (scope === null) return tabKeys;
  return new Set([...scope].filter((key) => tabKeys.has(key)));
}

export function withSidebarTabOverride(
  overrides: Readonly<Record<string, string>>,
  keys: ReadonlyArray<string>,
  tabId: string,
): Record<string, string> {
  const next = { ...overrides };
  for (const key of keys) next[key] = tabId;
  return next;
}

export function workflowNeedsAttention(workflow: ThreadWorkflow, now: string) {
  return (
    workflow.status === "input" ||
    workflow.status === "blocked" ||
    workflow.status === "review" ||
    workflow.status === "send" ||
    ((workflow.status === "meeting" || workflow.status === "waiting") &&
      workflow.followUpAt !== undefined &&
      Date.parse(workflow.followUpAt) <= Date.parse(now))
  );
}

/** Only use the current handoff. A title mentioning email can describe a technical bug. */
export function communicationNeeded(view: WorkView, text?: string) {
  return (
    view === "send" ||
    (view === "actionable" &&
      /\b(email|gmail|slack|plain reply|reply|respond|nudge|outreach|message|text back|contact|call back|follow[- ]?up with|send to)\b/i.test(
        text ?? "",
      ))
  );
}

export function matchesAccountFocus(
  members: ReadonlySet<string> | null,
  member: string,
  urgent: boolean,
) {
  return !members || members.has(member) || urgent;
}
