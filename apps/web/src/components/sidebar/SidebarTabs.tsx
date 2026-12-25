import { AccountFocus, accountCounts, countAccountThread } from "./AccountFocus";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { PriorityLevel } from "@t3tools/contracts/settings";
import {
  countTabAttention,
  matchesPriority,
  priorityColor,
  type PriorityCounts,
  priorityRank,
  executionRank,
  nextAccountDate,
} from "../../sidebarPriority";
import { persistPriority } from "../../hooks/useSettings";
import { WorkflowDialog } from "./WorkflowDialog";
import { useNowAfterDeadlines } from "../../hooks/useDeadline";
import { useEffect, useRef, useState } from "react";
import {
  persistServerThreadTab,
  persistClientSettingsUpdate,
  useClientSettings,
} from "../../hooks/useSettings";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  ACTIVE_SIDEBAR_TAB_KEY,
  ActiveSidebarTabSchema,
  assignSidebarTabs,
  intersectTabScope,
  resolveThreadTabId,
  currentNextAction,
  matchesWorkFilter,
  communicationNeeded,
  matchesAccountFocus,
  effectiveWorkflow,
  threadWorkView,
  type WorkFilter,
  withSidebarTabOverride,
} from "../../sidebarTabs";
import type { SidebarThreadSummary } from "../../types";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt, useSnoozeWakeClock } from "../Sidebar.logic";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function SidebarPriorityTab({
  id,
  name,
  counts,
}: {
  id: string;
  name: string;
  counts: PriorityCounts | undefined;
}) {
  const gt = useGT();
  const levels = PriorityLevel.literals;
  const total = levels.reduce((sum, level) => sum + (counts?.[level] ?? 0), 0);
  const labels = { P0: gt`Urgent`, P1: gt`High`, P2: gt`Normal`, P3: gt`Low` };
  const summary = gt`${{ tab: name }}, ${{ count: total }} need you`;
  const details = levels.map((level) => level + " " + labels[level] + " " + (counts?.[level] ?? 0));
  const tab = (
    <Toggle
      value={id}
      data-testid="sidebar-tab"
      className="min-w-0 overflow-hidden"
      aria-label={total ? [summary, ...details].join(", ") : name}
    >
      <span className="truncate text-xs">{name}</span>
    </Toggle>
  );
  return (
    <Tooltip disabled={!total}>
      <TooltipTrigger render={tab} />
      <TooltipPopup side="bottom">
        <div className="mb-1 font-medium">{summary}</div>
        {levels.map((level) => (
          <div key={level} className="flex justify-between gap-4 tabular-nums">
            <span>
              <span className={priorityColor[level]}>{level}</span> {labels[level]}
            </span>
            <span>{counts?.[level] ?? 0}</span>
          </div>
        ))}
      </TooltipPopup>
    </Tooltip>
  );
}

export function SidebarPriorityFilter({
  counts,
  value,
  onChange,
}: {
  counts?: PriorityCounts | undefined;
  value: PriorityLevel | null;
  onChange: (level: PriorityLevel | null) => void;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      aria-label={gt`Priority`}
      variant="default"
      size="compact"
      className="mx-2 mb-1 w-[calc(100%-1rem)] *:flex-1"
      value={[value ?? "all"]}
      onValueChange={([next]) =>
        onChange(PriorityLevel.literals.find((level) => level === next) ?? null)
      }
    >
      <Toggle value="all">
        <span className="text-xs">{gt`All`}</span>
      </Toggle>
      {PriorityLevel.literals.map((level) => (
        <Toggle key={level} value={level}>
          <span dir="ltr" className="inline-flex items-baseline gap-1 text-xs tabular-nums">
            <span className={priorityColor[level]}>{level}</span>
            {counts?.[level] ? (
              <span className="text-muted-foreground">({counts[level]})</span>
            ) : null}
          </span>
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

export function SidebarWorkFilter({
  value,
  onChange,
}: {
  value: WorkFilter;
  onChange: (value: WorkFilter) => void;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      aria-label={gt`Work status`}
      size="compact"
      className="mx-2 mb-1 w-[calc(100%-1rem)] *:flex-auto"
      value={[value]}
      onValueChange={([next]) => {
        if (
          next === "send" ||
          next === "quick" ||
          next === "actionable" ||
          next === "waiting" ||
          next === "all"
        )
          onChange(next);
      }}
    >
      <Toggle value="actionable">
        <span className="truncate text-xs">{gt`Actionable`}</span>
      </Toggle>
      <Tooltip>
        <TooltipTrigger
          render={
            <Toggle value="quick" aria-label={gt`Quick wins`}>
              <span aria-hidden="true" className="text-xs">
                ⚡
              </span>
            </Toggle>
          }
        />
        <TooltipPopup>{gt`Quick wins under two minutes`}</TooltipPopup>
      </Tooltip>
      <Toggle value="send">
        <span className="truncate text-xs">{gt`Send`}</span>
      </Toggle>
      <Toggle value="waiting">
        <span className="truncate text-xs">{gt`Waiting`}</span>
      </Toggle>
      <Toggle value="all">
        <span className="truncate text-xs">{gt`All`}</span>
      </Toggle>
    </ToggleGroup>
  );
}

const PROJECT_MENU_PREFIX = "sidebar-tab:";
const THREAD_MENU_PREFIX = "sidebar-thread-tab:";

type TabThread = Pick<SidebarThreadSummary, "environmentId" | "id" | "projectId">;

const threadKeyOf = (thread: TabThread) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

export function persistThreadTab(
  threadKey: string,
  tabId: string,
  mode: "initial" | "explicit" = "explicit",
) {
  const ref = parseScopedThreadKey(threadKey);
  if (ref) persistServerThreadTab(ref.environmentId, ref.threadId, tabId, mode);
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
  readonly clearProjectScope: () => void;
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
  const [selectedPriority, setSelectedPriority] = useState<PriorityLevel | null>(null);
  const [selectedWork, setSelectedWork] = useState<WorkFilter>("actionable");
  const workFilter = enabled ? selectedWork : "all";
  const workViews = new Map<string, Exclude<WorkFilter, "quick">>();
  const quickWins = new Set<string>();
  const priorityFilter = enabled ? selectedPriority : null;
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
      : resolveThreadTabId(
          tabs,
          threadTabs,
          threadKeyOf(thread),
          projectTabs,
          input.serverConfigs.get(thread.environmentId)?.settings.threadSidebarAssignments[
            thread.id
          ],
        );
  };

  const [focusKey, setFocusKey] = useState("");
  const [replies, setReplies] = useState(false);
  const accounts = input.projectGroups.filter(
    (group) =>
      !group.archived &&
      assignment.projectTabsByGroupKey.get(group.projectKey)?.choiceTabIds.includes("issues"),
  );
  const countsByMember = new Map<string, ReturnType<typeof accountCounts>>();
  const accountRows = accounts.map((group) => {
    const counts = accountCounts();
    for (const ref of group.memberProjectRefs)
      countsByMember.set(`${ref.environmentId}:${ref.projectId}`, counts);
    return {
      key: group.projectKey,
      name: group.displayName,
      counts,
      icon: (
        <ProjectFavicon
          project={group}
          fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
          className="size-4 shrink-0"
          defer
        />
      ),
    };
  });
  const focus = accounts.find((group) => group.projectKey === focusKey);
  const members = focus
    ? new Set(focus.memberProjectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
    : null;
  const acrossTabs = !!focus || replies;
  const included = new Set<string>();
  const totals = new Map<string, PriorityCounts>();
  const [editing, setEditing] = useState<TabThread | null>(null);
  const workflowFor = (thread: TabThread) =>
    input.serverConfigs.get(thread.environmentId)?.settings.threadWorkflows?.[thread.id];
  const dateFor = (thread: TabThread) => {
    const settings = input.serverConfigs.get(thread.environmentId)?.settings;
    return workflowFor(thread)?.status === "done"
      ? undefined
      : nextAccountDate(
          settings?.threadDueDates?.[thread.id]?.date,
          settings?.threadTargets?.[thread.id]?.date,
        );
  };
  const deadlines: number[] = [];
  if (enabled)
    for (const thread of input.threads) {
      const due = workflowFor(thread)?.followUpAt;
      if (due) deadlines.push(Date.parse(due));
      const date = dateFor(thread);
      if (date) {
        const day = new Date(date + "T00:00:00");
        deadlines.push(
          day.getTime(),
          day.setDate(day.getDate() - 1),
          day.setDate(day.getDate() + 2),
        );
      }
    }
  const now = new Date(
    Math.max(useSnoozeWakeClock(input.threads), useNowAfterDeadlines(deadlines)),
  ).toISOString();
  const ranks = new Map<string, number>();
  const needsYou = new Set<string>();
  const priorityFor = (thread: TabThread) =>
    input.serverConfigs.get(thread.environmentId)?.settings.threadPriorities?.[thread.id];
  const attentionByTab = new Map<string, PriorityCounts>();
  // Projects listed in the active tab: those it is a choice for, plus any whose thread moved in.
  const activeTabProjectKeys = new Set<string>();
  for (const [memberKey, projectTabs] of assignment.projectTabsByMemberKey) {
    if (acrossTabs || (activeTabId !== null && projectTabs.choiceTabIds.includes(activeTabId))) {
      activeTabProjectKeys.add(memberKey);
    }
  }
  let routeTabId: string | null = null;
  if (enabled) {
    for (const thread of filterVisibleThreadListThreads(input.threads, {
      delegatedUnderParent: input.delegatedUnderParent,
    })) {
      const tabId = threadTabId(thread);

      const key = threadKeyOf(thread);
      if (key === input.routeThreadKey) routeTabId = tabId;
      if (tabId === activeTabId)
        activeTabProjectKeys.add(`${thread.environmentId}:${thread.projectId}`);
      const lastVisitedAt = resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        lastVisitedAtById[key],
      );
      const workflow = effectiveWorkflow(thread, workflowFor(thread));
      const { view, attention: actionable } = threadWorkView(thread, lastVisitedAt, now, workflow);
      const account = countsByMember.get(`${thread.environmentId}:${thread.projectId}`);
      if (
        account &&
        thread.settledOverride !== "settled" &&
        (workflow?.status !== "done" || actionable)
      ) {
        countAccountThread(account, tabId, actionable, priorityFor(thread)?.level);
      }
      workViews.set(key, view);
      const action = input.serverConfigs.get(thread.environmentId)?.settings.threadNextActions?.[
        thread.id
      ];
      const handoff = currentNextAction(thread, action, view);
      if (handoff?.effort === "under-2") quickWins.add(key);
      const inFocus = matchesAccountFocus(
        members,
        `${thread.environmentId}:${thread.projectId}`,
        priorityFor(thread)?.level === "P0" && (view === "actionable" || view === "send"),
      );
      if (
        acrossTabs &&
        inFocus &&
        (!replies || communicationNeeded(view, handoff?.text)) &&
        (!replies || thread.settledOverride !== "settled")
      ) {
        included.add(key);
        if (actionable) countTabAttention(totals, "all", priorityFor(thread)?.level);
      }
      if (tabId === null) continue;
      const level = priorityFor(thread)?.level;
      if (acrossTabs || tabId === activeTabId) {
        const settings = input.serverConfigs.get(thread.environmentId)?.settings;
        ranks.set(
          key,
          priorityRank(level, workflow, actionable, now) +
            executionRank(
              priorityFor(thread)?.reason,
              settings?.threadDueDates?.[thread.id]?.date,
              settings?.threadTargets?.[thread.id]?.date,
              now,
              quickWins.has(key),
              view === "send",
            ),
        );
      }
      if (actionable) {
        needsYou.add(key);
        countTabAttention(attentionByTab, tabId, level);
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
    if (!acrossTabs && routeTabId !== null && routeTabId !== activeTabId)
      setStoredTabId(routeTabId);
  }, [lastRouteKey, input.routeThreadKey, routeTabId, activeTabId, setStoredTabId, acrossTabs]);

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
    priorityFilter,
    workFilter,
    needsYou: (thread: TabThread) => needsYou.has(threadKeyOf(thread)),
    rank: enabled ? (thread: TabThread) => ranks.get(threadKeyOf(thread)) ?? 2 : null,
    narrowScope: (scope: ReadonlySet<string> | null) =>
      enabled ? intersectTabScope(scope, activeTabProjectKeys) : scope,
    filterThreads: <T extends TabThread>(threads: ReadonlyArray<T>): ReadonlyArray<T> =>
      enabled
        ? threads.filter((thread) => {
            const key = threadKeyOf(thread);
            if (!matchesWorkFilter(workFilter, workViews.get(key), quickWins.has(key)))
              return false;
            if (priorityFilter && !matchesPriority(priorityFilter, priorityFor(thread)?.level))
              return false;
            const tabId = threadTabId(thread);
            return acrossTabs ? included.has(key) : tabId === null || tabId === activeTabId;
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
      enabled
        ? [
            tabMenu(THREAD_MENU_PREFIX, threadTabId(thread)) as ContextMenuItem<Id>,
            {
              id: "priority-menu" as Id,
              label: gt`Priority`,
              children: [
                ...PriorityLevel.literals.map((level, index) => ({
                  id: ("priority-" + level) as Id,
                  label: level + " · " + [gt`Urgent`, gt`High`, gt`Normal`, gt`Low`][index],
                  checked:
                    priorityFor(thread)?.manual === true && priorityFor(thread)?.level === level,
                })),
                {
                  id: "priority-auto" as Id,
                  label: gt`Automatic`,
                  checked: !priorityFor(thread)?.manual,
                },
              ],
            },
            { id: "workflow-status" as Id, label: gt`Work status…` },
          ]
        : [],
    /** True when the click was a tab move, handled here. */
    handleThreadMenuValue: (thread: TabThread, value: string | null): boolean => {
      if (value?.startsWith("priority-")) {
        const level = PriorityLevel.literals.find((item) => value === "priority-" + item);
        if (level || value === "priority-auto")
          persistPriority(thread.environmentId, thread.id, level);
        return true;
      }
      if (value === "workflow-status") {
        setEditing(thread);
        return true;
      }
      const tabId = pickedTab(THREAD_MENU_PREFIX, value);
      if (tabId === null) return false;
      if (tabId !== "") persistThreadTab(threadKeyOf(thread), tabId);
      return true;
    },
    strip: enabled ? (
      <>
        {editing && <WorkflowDialog thread={editing} close={() => setEditing(null)} />}
        <ToggleGroup
          aria-label={gt`Sidebar tabs`}
          size="compact"
          className="mx-2 mb-1 w-[calc(100%-1rem)] *:flex-auto"
          value={acrossTabs || activeTabId === null ? [] : [activeTabId]}
          onValueChange={(next) => {
            const value = next[0];
            if (value !== undefined) {
              setReplies(false);
              setFocusKey("");
              setStoredTabId(value);
            }
          }}
        >
          {tabs.map((tab) => (
            <SidebarPriorityTab
              key={tab.id}
              id={tab.id}
              name={tab.name}
              counts={attentionByTab.get(tab.id)}
            />
          ))}
        </ToggleGroup>
        <div className="mx-2 mb-1 flex items-center gap-1 text-xs">
          <AccountFocus
            accounts={accountRows}
            value={focus?.projectKey ?? ""}
            onChange={(key) => {
              if (key) input.clearProjectScope();
              setFocusKey(key);
              setSelectedPriority(null);
              setSelectedWork("actionable");
            }}
          />
          <button
            type="button"
            aria-pressed={replies}
            aria-description={gt`Messages and approvals across tabs`}
            className="h-6 rounded-md px-2 text-muted-foreground hover:bg-accent aria-pressed:bg-accent aria-pressed:text-foreground"
            onClick={() => {
              setReplies(!replies);
              setSelectedWork("actionable");
            }}
          >{gt`Replies`}</button>
        </div>
        <SidebarPriorityFilter
          counts={
            acrossTabs
              ? totals.get("all")
              : activeTabId
                ? attentionByTab.get(activeTabId)
                : undefined
          }
          value={priorityFilter}
          onChange={setSelectedPriority}
        />
        <SidebarWorkFilter
          value={workFilter}
          onChange={(value) => {
            if (value === "waiting" || value === "all") setReplies(false);
            setSelectedWork(value);
          }}
        />
      </>
    ) : null,
  };
}
