import { ChevronDownIcon, ChevronRightIcon, SlidersHorizontalIcon } from "lucide-react";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { AccountFocus, accountCounts, countAccountThread } from "./AccountFocus";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  globalQueuePositions,
  isBackgroundReference,
  filterVisibleThreadListThreads,
} from "@t3tools/client-runtime/state/thread-list";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { PriorityLevel } from "@t3tools/contracts/settings";
import {
  countTabAttention,
  matchesPriority,
  priorityColor,
  type PriorityCounts,
  queueScore,
  executionBreakdown,
  queueContext,
  nextAccountDate,
} from "../../sidebarPriority";
import { persistPriority } from "../../hooks/useSettings";
import { WorkflowDialog } from "./WorkflowDialog";
import { useNowAfterDeadlines } from "../../hooks/useDeadline";
import { useState } from "react";
import {
  persistServerThreadTab,
  persistClientSettingsUpdate,
  useClientSettings,
} from "../../hooks/useSettings";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  useQueueType,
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
  type WorkView,
  withSidebarTabOverride,
} from "../../sidebarTabs";
import type { SidebarThreadSummary } from "../../types";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt, useSnoozeWakeClock } from "../Sidebar.logic";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function QueueTypeFilter({
  tabs,
  value,
  onChange,
}: {
  tabs: ReadonlyArray<{ id: string; name: string }>;
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const gt = useGT();
  return (
    <select
      aria-label={gt`Work type`}
      className="h-7 min-w-0 flex-1 truncate rounded-md bg-muted/50 px-1 text-xs text-foreground"
      value={value ?? ""}
      onChange={(event) => onChange(event.currentTarget.value || null)}
    >
      <option value="">{gt`All types`}</option>
      {tabs.map((tab) => (
        <option key={tab.id} value={tab.id}>
          {tab.name}
        </option>
      ))}
    </select>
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
      className="shrink-0"
      value={[value ?? "all"]}
      onValueChange={([next]) =>
        onChange(PriorityLevel.literals.find((level) => level === next) ?? null)
      }
    >
      {(!counts || value) && (
        <Toggle value="all">
          <span className="text-xs">{gt`All`}</span>
        </Toggle>
      )}
      {PriorityLevel.literals.map((level) => (
        <Toggle key={level} value={level}>
          <span dir="ltr" className="inline-flex items-baseline gap-1 text-xs tabular-nums">
            <span className={priorityColor[level]}>{level}</span>
            {counts ? <span className="text-muted-foreground">{counts[level] ?? 0}</span> : null}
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
  value: WorkFilter | "background";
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
          next === "open" ||
          next === "actionable" ||
          next === "waiting" ||
          next === "all"
        )
          onChange(next);
      }}
    >
      <Toggle value="open">
        <span className="truncate text-xs">{gt`Open`}</span>
      </Toggle>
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

// Keep the original assignments for agents and creation, with one cross-type queue.
export function useSidebarTabs(input: {
  readonly projectGroups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly threads: ReadonlyArray<SidebarThreadSummary>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly delegatedUnderParent: ReadonlySet<string>;

  readonly clearProjectScope: () => void;
}) {
  const gt = useGT();
  const tabs = useClientSettings((settings) => settings.sidebarTabs);
  const overrides = useClientSettings((settings) => settings.sidebarTabOverrides);
  const threadTabs = useClientSettings((settings) => settings.sidebarThreadTabs);
  const lastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const storedTabId = useQueueType((state) => state.id);
  const [background, setBackground] = useState(false);
  const references = new Set<string>();
  const factors = new Map<string, ReturnType<typeof executionBreakdown>>();
  const candidates: { key: string; score: number; createdAt: string }[] = [];
  const enabled = tabs.length > 0;
  const [selectedPriority, setSelectedPriority] = useState<PriorityLevel | null>(null);
  const [selectedWork, setSelectedWork] = useState<WorkFilter>("open");
  const workFilter = enabled ? selectedWork : "all";
  const workViews = new Map<string, WorkView>();
  const quickWins = new Set<string>();
  const priorityFilter = enabled ? selectedPriority : null;
  const activeTabId = tabs.find((tab) => tab.id === storedTabId)?.id ?? null;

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
  const assistantProjects = new Set(
    input.projectGroups
      .filter((group) => /(?:^|[/\\])Assistant[/\\]?$/i.test(group.workspaceRoot))
      .flatMap((group) =>
        group.memberProjectRefs.map((ref) => ref.environmentId + ":" + ref.projectId),
      ),
  );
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

  // Projects listed in the active tab: those it is a choice for, plus any whose thread moved in.
  const activeTabProjectKeys = new Set<string>();
  for (const [memberKey, projectTabs] of assignment.projectTabsByMemberKey) {
    if (activeTabId === null || projectTabs.choiceTabIds.includes(activeTabId)) {
      activeTabProjectKeys.add(memberKey);
    }
  }

  if (enabled) {
    for (const thread of filterVisibleThreadListThreads(input.threads, {
      delegatedUnderParent: input.delegatedUnderParent,
    })) {
      const tabId = threadTabId(thread);

      const key = threadKeyOf(thread);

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
      const level = priorityFor(thread)?.level;
      const reference = isBackgroundReference({
        assistant: assistantProjects.has(thread.environmentId + ":" + thread.projectId),
        view: view === "working" ? "actionable" : view,
        attention: actionable,
        assigned: !!level || !!workflow || !!dateFor(thread),
        hasAction: !!handoff || (view === "working" && !!action),
      });
      const eligible = !reference && matchesWorkFilter("open", view, false);
      if (actionable || handoff || view === "send") needsYou.add(key);
      const settings = input.serverConfigs.get(thread.environmentId)?.settings;
      const breakdown = executionBreakdown(
        priorityFor(thread)?.reason,
        settings?.threadDueDates?.[thread.id]?.date,
        settings?.threadTargets?.[thread.id]?.date,
        now,
        quickWins.has(key),
        view === "send",
      );
      const score = queueScore(level, view, !!thread.pinnedAt, breakdown.score);
      if (eligible) factors.set(key, breakdown);
      ranks.set(key, score);
      if (eligible) candidates.push({ key, score, createdAt: thread.createdAt });
      if (reference) references.add(key);
      if (
        inFocus &&
        (activeTabId === null || tabId === null || tabId === activeTabId) &&
        (!replies ||
          (communicationNeeded(
            view,
            handoff ? [handoff.text, handoff.detail].join(" ") : undefined,
          ) &&
            thread.settledOverride !== "settled"))
      ) {
        included.add(key);
        if (eligible) countTabAttention(totals, "all", level);
      }
    }
  }
  const positions = globalQueuePositions(candidates);
  const open = workFilter === "open" && !background;
  function rank(thread: TabThread) {
    const key = threadKeyOf(thread);
    return positions.get(key) ?? positions.size + 1 + (ranks.get(key) ?? 2);
  }
  const context = queueContext(
    positions,
    ranks,
    new Map(candidates.map((c) => [c.key, c.createdAt])),
  );
  const explain = (key: string) => {
    const item = context.get(key);
    const f = factors.get(key);
    if (!item || !f) return undefined;
    const signals = [
      Math.floor(ranks.get(key)!) === 1 && gt`Pinned after P0`,
      workViews.get(key) === "done" && gt`Done items follow unfinished work`,
      f.impact && gt`Customer impact`,
      f.commitment && gt`Commitment`,
      f.delivery === 0 && gt`Past due`,
      f.delivery === 0.25 && gt`Due today`,
      f.delivery === 0.5 && gt`Due tomorrow`,
      f.waiting && (f.send ? gt`Ready to send` : gt`Waiting on us`),
      f.quick && gt`Under 2 min`,
      f.progress === 0 && gt`Past target`,
      f.progress === 0.25 && gt`Target today`,
      f.progress === 0.5 && gt`Target tomorrow`,
    ].filter(Boolean);
    if (item.tie === "age") signals.push(gt`Tied items use oldest first`);
    if (item.tie === "id") signals.push(gt`Same time and score, ordered by thread ID`);
    return [gt`${{ position: item.index }} of ${{ total: item.total }} in tier`, ...signals].join(
      " · ",
    );
  };
  const resetQueue = () => {
    setFocusKey("");
    setReplies(false);
    setBackground(false);
    setSelectedWork("open");
    setSelectedPriority(null);
    useQueueType.setState({ id: null });
    input.clearProjectScope();
  };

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

  const workLabels = {
    open: gt`Open`,
    actionable: gt`Actionable`,
    quick: gt`Quick wins`,
    send: gt`Send`,
    waiting: gt`Waiting`,
    all: gt`All`,
  };
  const workControls = (
    <SidebarWorkFilter
      value={background ? "background" : workFilter}
      onChange={(value) => {
        setBackground(false);
        if (value === "waiting" || value === "all") setReplies(false);
        setSelectedWork(value);
      }}
    />
  );
  return {
    enabled,
    priorityFilter,
    workFilter,
    needsYou: (thread: TabThread) => needsYou.has(threadKeyOf(thread)),
    positions,
    explain,
    rank: enabled ? rank : null,
    open,
    narrowScope: (scope: ReadonlySet<string> | null) =>
      enabled && activeTabId !== null ? intersectTabScope(scope, activeTabProjectKeys) : scope,
    filterThreads: <T extends TabThread>(threads: ReadonlyArray<T>): ReadonlyArray<T> =>
      enabled
        ? threads.filter((thread) => {
            const key = threadKeyOf(thread);
            if (background)
              return (
                references.has(key) &&
                included.has(key) &&
                matchesPriority(priorityFilter, priorityFor(thread)?.level)
              );
            if (workFilter !== "all" && references.has(key)) return false;
            if (workFilter === "actionable" && !needsYou.has(key)) return false;
            if (!matchesWorkFilter(workFilter, workViews.get(key), quickWins.has(key)))
              return false;
            if (priorityFilter && !matchesPriority(priorityFilter, priorityFor(thread)?.level))
              return false;
            return included.has(key);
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
    filters: enabled ? (
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              className="flex h-7 items-center gap-1 rounded-md px-1.5 text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover"
            />
          }
        >
          <SlidersHorizontalIcon className="size-4" />
          {gt`Filters`}
          {(activeTabId || replies) && (
            <span className="max-w-20 truncate font-medium text-sidebar-foreground">
              {[tabs.find((tab) => tab.id === activeTabId)?.name, replies && gt`Replies`]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
        </PopoverTrigger>
        <PopoverPopup width="lg" align="end" padding="compact" aria-label={gt`Filters`}>
          <div className="mb-2 flex items-center gap-1 text-xs">
            <QueueTypeFilter
              tabs={tabs}
              value={activeTabId}
              onChange={(id) => {
                setBackground(false);
                useQueueType.setState({ id });
              }}
            />
            <button
              type="button"
              aria-pressed={replies}
              aria-description={gt`Messages and approvals`}
              className="h-6 rounded-md px-2 text-muted-foreground hover:bg-accent aria-pressed:bg-accent aria-pressed:text-foreground"
              onClick={() => {
                setBackground(false);
                setReplies(!replies);
                setSelectedWork("open");
              }}
            >{gt`Replies`}</button>
          </div>
          {workControls}
          <button
            type="button"
            className="mt-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={resetQueue}
          >
            {gt`Global queue`} · {gt`Reset`}
          </button>
        </PopoverPopup>
      </Popover>
    ) : null,
    shelf: enabled ? (
      <button
        type="button"
        aria-pressed={background}
        onClick={() => {
          resetQueue();
          setBackground(!background);
        }}
        className="my-1 flex h-9 w-full items-center gap-2 rounded-lg bg-info/8 px-3 text-xs text-sidebar-muted-foreground hover:bg-info/15 aria-pressed:bg-info/20"
      >
        {gt`Background`}
        <span className="ms-auto tabular-nums">{references.size}</span>
        <ChevronRightIcon className="size-3.5" />
      </button>
    ) : null,
    strip: enabled ? (
      <>
        {editing && <WorkflowDialog thread={editing} close={() => setEditing(null)} />}
        <div className="mx-2 mb-1 flex flex-wrap items-center gap-x-1 text-xs">
          <Popover>
            <PopoverTrigger
              render={
                <button
                  type="button"
                  className="flex h-7 items-center gap-1 rounded px-1 font-medium hover:bg-sidebar-row-hover"
                />
              }
            >
              {background ? gt`Background` : workLabels[workFilter]}{" "}
              <span className="font-normal tabular-nums text-muted-foreground">
                {background ? references.size : positions.size}
              </span>
              <ChevronDownIcon className="size-3" />
            </PopoverTrigger>
            <PopoverPopup width="lg" align="start" padding="compact" aria-label={gt`Work status`}>
              {workControls}
            </PopoverPopup>
          </Popover>
          <AccountFocus
            accounts={accountRows}
            value={focus?.projectKey ?? ""}
            onChange={(key) => {
              if (key) input.clearProjectScope();
              setBackground(false);
              setFocusKey(key);
              setSelectedPriority(null);
              setSelectedWork("open");
            }}
          />

          <div className="ms-auto">
            {" "}
            <SidebarPriorityFilter
              counts={totals.get("all")}
              value={priorityFilter}
              onChange={setSelectedPriority}
            />
          </div>
        </div>
      </>
    ) : null,
  };
}
