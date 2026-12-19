import type { EnvironmentId, SidebarTab } from "@t3tools/contracts";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import { Schema } from "effect";
import type { SidebarProjectSnapshot } from "./sidebarProjectGrouping";
import type { SidebarThreadSummary } from "./types";

export const DEFAULT_SIDEBAR_TABS: ReadonlyArray<SidebarTab> = [
  { id: "builds", name: "Builds", folders: ["~/Projects/Clients"], pickOnly: true },
  { id: "issues", name: "Issues", folders: ["~/Projects/Clients"], pickOnly: false },
  { id: "communication", name: "Communication", folders: [], pickOnly: false },
];

/** Shared by the sidebar strip and the new-thread picker, which defaults to the open tab. */
export const ACTIVE_SIDEBAR_TAB_KEY = "t3code:sidebar-active-tab";
export const ActiveSidebarTabSchema = Schema.NullOr(Schema.String);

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
): string {
  const picked = threadTabs[threadKey];
  return picked !== undefined && tabs.some((tab) => tab.id === picked)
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

/** Matches the sidebar's own "needs you" dot: a question, approval, failure, or unseen result. */
export function threadNeedsAttention(
  thread: SidebarThreadSummary,
  lastVisitedAt: string | null | undefined,
  now: string,
): boolean {
  if (thread.archivedAt !== null || effectiveSnoozed(thread, { now })) return false;
  const row = { ...thread, lastVisitedAt };
  const status = resolveThreadListRowStatus(row);
  return (
    status === "input" ||
    status === "action" ||
    status === "approval" ||
    status === "request" ||
    status === "limited" ||
    status === "failed" ||
    (status === "ready" && hasUnseenCompletion(row))
  );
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
