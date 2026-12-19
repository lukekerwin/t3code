import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import type { ContextMenuItem, EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";
import { persistClientSettingsUpdate, useClientSettings } from "../../hooks/useSettings";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  ACTIVE_SIDEBAR_TAB_KEY,
  ActiveSidebarTabSchema,
  assignSidebarTabs,
  intersectTabScope,
  resolveThreadTabId,
  threadNeedsAttention,
  withSidebarTabOverride,
} from "../../sidebarTabs";
import type { SidebarThreadSummary } from "../../types";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt, useSnoozeWakeClock } from "../Sidebar.logic";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const PROJECT_MENU_PREFIX = "sidebar-tab:";
const THREAD_MENU_PREFIX = "sidebar-thread-tab:";

type TabThread = Pick<SidebarThreadSummary, "environmentId" | "id" | "projectId">;

const threadKeyOf = (thread: TabThread) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

export function persistThreadTab(threadKey: string, tabId: string) {
  void persistClientSettingsUpdate((current) => ({
    ...current,
    sidebarThreadTabs: withSidebarTabOverride(current.sidebarThreadTabs, [threadKey], tabId),
  })).catch((error) => console.error("Failed to move thread to tab", error));
}

/**
 * Sidebar tabs narrow every section (pinned included) to the threads in the active tab. A thread
 * sits in the tab it picked, else its project's home tab, so one project can span tabs.
 * Returns pass-throughs when no tabs are configured, so the sidebar behaves as upstream.
 */
export function useSidebarTabs(input: {
  readonly projectGroups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly threads: ReadonlyArray<SidebarThreadSummary>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly routeThreadKey: string | null;
}) {
  const gt = useGT();
  const tabs = useClientSettings((settings) => settings.sidebarTabs);
  const overrides = useClientSettings((settings) => settings.sidebarTabOverrides);
  const threadTabs = useClientSettings((settings) => settings.sidebarThreadTabs);
  const lastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const [storedTabId, setStoredTabId] = useLocalStorage(
    ACTIVE_SIDEBAR_TAB_KEY,
    null,
    ActiveSidebarTabSchema,
  );
  const enabled = tabs.length > 0;
  const activeTabId = tabs.find((tab) => tab.id === storedTabId)?.id ?? tabs[0]?.id ?? null;

  const assignment = assignSidebarTabs({
    tabs,
    overrides,
    groups: input.projectGroups,
    homeDirectoryFor: (environmentId) => input.serverConfigs.get(environmentId)?.homeDirectory,
  });
  /** Null when the thread's project is unknown; such threads show in every tab. */
  const threadTabId = (thread: TabThread): string | null => {
    const projectTabs = assignment.projectTabsByMemberKey.get(
      `${thread.environmentId}:${thread.projectId}`,
    );
    return projectTabs === undefined
      ? null
      : resolveThreadTabId(tabs, threadTabs, threadKeyOf(thread), projectTabs);
  };

  const now = new Date(useSnoozeWakeClock(input.threads)).toISOString();
  const attentionByTab = new Map<string, number>();
  // Projects listed in the active tab: those it is a choice for, plus any whose thread moved in.
  const activeTabProjectKeys = new Set<string>();
  for (const [memberKey, projectTabs] of assignment.projectTabsByMemberKey) {
    if (activeTabId !== null && projectTabs.choiceTabIds.includes(activeTabId)) {
      activeTabProjectKeys.add(memberKey);
    }
  }
  let routeTabId: string | null = null;
  if (enabled) {
    for (const thread of filterVisibleThreadListThreads(input.threads, {
      delegatedUnderParent: input.delegatedUnderParent,
    })) {
      const tabId = threadTabId(thread);
      if (tabId === null) continue;
      const key = threadKeyOf(thread);
      if (key === input.routeThreadKey) routeTabId = tabId;
      if (tabId === activeTabId)
        activeTabProjectKeys.add(`${thread.environmentId}:${thread.projectId}`);
      const lastVisitedAt = resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        lastVisitedAtById[key],
      );
      if (threadNeedsAttention(thread, lastVisitedAt, now)) {
        attentionByTab.set(tabId, (attentionByTab.get(tabId) ?? 0) + 1);
      }
    }
  }

  // Opening a thread from another tab (a notification, link or the palette) switches to its
  // tab once, so the open thread is listed; switching tabs afterwards stays put.
  const lastRouteKey = useRef(input.routeThreadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows route navigation (an external source) into the persisted active tab
  useEffect(() => {
    if (lastRouteKey.current === input.routeThreadKey) return;
    lastRouteKey.current = input.routeThreadKey;
    if (routeTabId !== null && routeTabId !== activeTabId) setStoredTabId(routeTabId);
  }, [lastRouteKey, input.routeThreadKey, routeTabId, activeTabId, setStoredTabId]);

  const setGroupTab = (group: SidebarProjectSnapshot, tabId: string) => {
    void persistClientSettingsUpdate((current) => ({
      ...current,
      sidebarTabOverrides: withSidebarTabOverride(
        current.sidebarTabOverrides,
        // Member keys too, so the new-thread picker, which knows only the project, sees it.
        [
          group.projectKey,
          ...group.memberProjectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`),
        ],
        tabId,
      ),
    })).catch((error) => console.error("Failed to move project to tab", error));
  };

  const tabMenu = (prefix: string, checkedTabId: string | null): ContextMenuItem => ({
    id: `${prefix}menu`,
    label: gt`Move to tab`,
    children: tabs.map((tab) => ({
      id: `${prefix}${tab.id}`,
      label: tab.name,
      checked: checkedTabId === tab.id,
    })),
  });
  const pickedTab = (prefix: string, value: string | null): string | null => {
    if (value === null || !value.startsWith(prefix)) return null;
    const tabId = value.slice(prefix.length);
    return tabs.some((tab) => tab.id === tabId) ? tabId : "";
  };

  return {
    enabled,
    narrowScope: (scope: ReadonlySet<string> | null) =>
      enabled ? intersectTabScope(scope, activeTabProjectKeys) : scope,
    filterThreads: <T extends TabThread>(threads: ReadonlyArray<T>): ReadonlyArray<T> =>
      enabled
        ? threads.filter((thread) => {
            const tabId = threadTabId(thread);
            return tabId === null || tabId === activeTabId;
          })
        : threads,
    includesGroup: (group: SidebarProjectSnapshot) =>
      !enabled ||
      group.memberProjectRefs.some((ref) =>
        activeTabProjectKeys.has(`${ref.environmentId}:${ref.projectId}`),
      ),
    menuItems: (group: SidebarProjectSnapshot): ContextMenuItem[] =>
      enabled
        ? [
            tabMenu(
              PROJECT_MENU_PREFIX,
              assignment.projectTabsByGroupKey.get(group.projectKey)?.homeTabId ?? null,
            ),
          ]
        : [],
    handleMenuValue: (group: SidebarProjectSnapshot, value: string | null): boolean => {
      const tabId = pickedTab(PROJECT_MENU_PREFIX, value);
      if (tabId === null) return false;
      if (tabId !== "") setGroupTab(group, tabId);
      return true;
    },
    // Typed as the host menu's ids so it appends to a typed menu; clicks on these ids come
    // back through handleThreadMenuValue before the host's own switch reads them.
    threadMenuItems: <Id extends string>(thread: TabThread): ContextMenuItem<Id>[] =>
      enabled ? [tabMenu(THREAD_MENU_PREFIX, threadTabId(thread)) as ContextMenuItem<Id>] : [],
    /** True when the click was a tab move, handled here. */
    handleThreadMenuValue: (thread: TabThread, value: string | null): boolean => {
      const tabId = pickedTab(THREAD_MENU_PREFIX, value);
      if (tabId === null) return false;
      if (tabId !== "") persistThreadTab(threadKeyOf(thread), tabId);
      return true;
    },
    strip: enabled ? (
      <ToggleGroup
        aria-label={gt`Sidebar tabs`}
        size="compact"
        className="mx-2 mb-1 w-[calc(100%-1rem)] *:flex-auto"
        value={activeTabId === null ? [] : [activeTabId]}
        onValueChange={(next) => {
          const value = next[0];
          if (value !== undefined) setStoredTabId(value);
        }}
      >
        {tabs.map((tab) => {
          const count = attentionByTab.get(tab.id) ?? 0;
          return (
            <Toggle
              key={tab.id}
              value={tab.id}
              data-testid="sidebar-tab"
              aria-label={count > 0 ? gt`${{ tab: tab.name }}, ${{ count }} need you` : tab.name}
            >
              <span className="truncate text-xs">{tab.name}</span>
              {count > 0 ? (
                <span className="-ms-1 shrink-0 text-xs tabular-nums text-muted-foreground">
                  ({count})
                </span>
              ) : null}
            </Toggle>
          );
        })}
      </ToggleGroup>
    ) : null,
  };
}
