import { useState, type ReactNode } from "react";
import { useGT } from "gt-react";
import { CalendarIcon, CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import { PriorityLevel, WorkflowStatus, ActionEffort } from "@t3tools/contracts/settings";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useNowAfterDeadlines } from "../../hooks/useDeadline";
import { priorityColor } from "../../sidebarPriority";
import { effortLabels, effectiveWorkflow } from "../../sidebarTabs";
import { useQuietThreadShell } from "../../state/entities";
import { useUiStateStore } from "../../uiStateStore";
import { cn } from "../../lib/utils";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import {
  QueueDateBadge,
  resolveSidebarThreadStatus,
  TopStatusIcon,
  WORKFLOW_BADGES,
} from "../sidebar/SidebarThreadRow";
import { workflowLabels, WorkflowDialog } from "../sidebar/WorkflowDialog";
import { Popover, PopoverTrigger, PopoverPopup } from "../ui/popover";

type Props = ScopedThreadRef & { compact?: boolean };
const item =
  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent focus-visible:ring-inset focus-visible:ring-1 focus-visible:ring-ring";
export function ThreadWorkControls(props: Props) {
  const enabled = useEnvironmentSettings(props.environmentId, (s) => s.sidebarTabs.length > 0);
  return enabled ? <Controls {...props} /> : null;
}
function Controls({ environmentId, threadId, compact }: Props) {
  const gt = useGT();
  const priority = useEnvironmentSettings(
    environmentId,
    (s) => s.threadPriorities[threadId]?.level,
  );
  const due = useEnvironmentSettings(environmentId, (s) => s.threadDueDates[threadId]?.date);
  const target = useEnvironmentSettings(environmentId, (s) => s.threadTargets[threadId]?.date);
  const save = useUpdateEnvironmentSettings(environmentId);
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  function commit(patch: Parameters<typeof save>[0]) {
    setSaving(true);
    save(patch, {
      onSaved: () => {
        setSaving(false);
        setEditing(null);
      },
      onFailed: () => setSaving(false),
    });
  }
  function field(label: string, value: ReactNode, content: ReactNode, stack = false) {
    return (
      <Popover
        open={editing === label}
        onOpenChange={(open) => {
          if (!saving) setEditing(open ? label : null);
        }}
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              className={cn(
                item,
                compact
                  ? "w-auto shrink-0 gap-1 px-1.5"
                  : stack
                    ? "flex-col items-start gap-1"
                    : "justify-between",
              )}
            />
          }
        >
          {compact ? (
            label === gt`Due date` ? (
              <CalendarIcon aria-hidden className="size-3.5 text-muted-foreground" />
            ) : null
          ) : (
            <span className="text-muted-foreground">{label}</span>
          )}
          {compact && <span className="sr-only">{label}</span>}
          {value}
        </PopoverTrigger>
        <PopoverPopup align="end" className="max-h-96 overflow-auto" width="sm">
          <fieldset disabled={saving}>
            <legend className="px-2 py-1 text-xs text-muted-foreground">{label}</legend>
            {content}
          </fieldset>
        </PopoverPopup>
      </Popover>
    );
  }
  function dateField(delivery: boolean) {
    const date = delivery ? due : target;
    const label = delivery ? gt`Due date` : gt`Progress target`;
    const write = (value: string) =>
      commit({
        [delivery ? "threadDueDates" : "threadTargets"]: {
          [threadId]: value ? { date: value, manual: true } : null,
        },
      });
    return field(
      label,
      date ? (
        <QueueDateBadge date={date} delivery={delivery} />
      ) : (
        <span>{compact ? gt`Set due` : gt`Set date`}</span>
      ),
      <form
        className="p-1"
        onSubmit={(e) => {
          e.preventDefault();
          write(String(new FormData(e.currentTarget).get("date") ?? ""));
        }}
      >
        <input
          type="date"
          name="date"
          aria-label={label}
          defaultValue={date ?? ""}
          className="w-full rounded border bg-background p-2 text-sm"
        />
        <div className="mt-2 flex justify-between">
          <button type="button" className={item} onClick={() => write("")}>{gt`Clear`}</button>
          <button className={cn(item, "justify-end")}>{gt`Save`}</button>
        </div>
      </form>,
    );
  }
  const level = field(
    gt`Priority`,
    priority ? (
      <span className={cn("font-medium", priorityColor[priority])}>{priority}</span>
    ) : (
      <span>{compact ? gt`Priority` : gt`Unset`}</span>
    ),
    [...PriorityLevel.literals, null].map((p) => (
      <button
        key={p ?? "clear"}
        className={cn(item, p && priorityColor[p])}
        onClick={() =>
          p === priority
            ? setEditing(null)
            : commit({ threadPriorities: { [threadId]: p ? { level: p, manual: true } : null } })
        }
      >
        {p ?? gt`Unset`}
        {(priority ?? null) === p && <CheckIcon className="ms-auto size-3.5" />}
      </button>
    )),
  );
  if (compact)
    return (
      <div
        data-thread-work-header=""
        className="flex shrink-0 items-center [-webkit-app-region:no-drag]"
      >
        {level}
        {dateField(true)}
      </div>
    );
  return (
    <div data-thread-details-block="work">
      <div className="border-b p-1.5 text-xs">
        {level}
        <WorkFields
          environmentId={environmentId}
          threadId={threadId}
          field={field}
          commit={commit}
          close={() => setEditing(null)}
        >
          {dateField(true)}
          {dateField(false)}
        </WorkFields>
      </div>
    </div>
  );
}
function WorkFields({
  environmentId,
  threadId,
  field,
  commit,
  close,
  children,
}: ScopedThreadRef & {
  field: (label: string, value: ReactNode, content: ReactNode, stack?: boolean) => ReactNode;
  commit: (patch: Parameters<ReturnType<typeof useUpdateEnvironmentSettings>>[0]) => void;
  close: () => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const ref = { environmentId, threadId };
  const thread = useQuietThreadShell(ref);
  const visited = useUiStateStore((s) => s.threadLastVisitedAtById[scopedThreadKey(ref)]);
  const saved = useEnvironmentSettings(environmentId, (s) => s.threadWorkflows[threadId]);
  const action = useEnvironmentSettings(environmentId, (s) => s.threadNextActions[threadId]);
  const [dialog, setDialog] = useState<WorkflowStatus | null>(null);
  const now = new Date(
    useNowAfterDeadlines([
      Date.parse(saved?.followUpAt ?? ""),
      Date.parse(thread?.snoozedUntil ?? ""),
    ]),
  ).toISOString();
  if (!thread) return <>{children}</>;
  const last = resolveThreadLastVisitedAt(thread.lastVisitedAt, visited);
  const runtime = resolveSidebarThreadStatus(thread, last, threadWokeAt(thread, { now }), gt);
  const workflow = effectiveWorkflow(thread, saved);
  const labels = workflowLabels(gt);
  const status =
    runtime.status === "ready" && !runtime.isWoke && workflow
      ? { ...WORKFLOW_BADGES[workflow.status], label: labels[workflow.status] }
      : runtime.topStatus;
  // A waiting thread can still have a planned next action. Discard stale handoffs after a reply.
  const next =
    action &&
    (!thread.latestUserMessageAt ||
      Date.parse(action.updatedAt) >= Date.parse(thread.latestUserMessageAt))
      ? action
      : null;
  const editAction = (
    <form
      className="grid gap-2 p-1 text-xs"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const text = String(data.get("action") ?? "").trim();
        const effort = ActionEffort.literals.find((v) => v === data.get("effort")) ?? null;
        commit({
          threadNextActions: {
            [threadId]: text
              ? {
                  text,
                  effort,
                  updatedAt: new Date().toISOString(),
                  ...(text === next?.text && next.detail ? { detail: next.detail } : {}),
                  ...(text === next?.text && next.facts ? { facts: next.facts } : {}),
                }
              : null,
          },
        });
      }}
    >
      <label>
        {gt`Next action`}
        <input
          name="action"
          required
          pattern=".*\S.*"
          maxLength={100}
          defaultValue={next?.text ?? ""}
          className="mt-1 w-full rounded border bg-background p-2"
        />
      </label>
      <label>
        {gt`Effort`}
        <select
          className="mt-1 w-full rounded border bg-background p-2"
          name="effort"
          defaultValue={next?.effort ?? ""}
        >
          <option value="">–</option>
          {ActionEffort.literals.map((v) => (
            <option key={v} value={v}>
              {effortLabels[v]}
            </option>
          ))}
        </select>
      </label>
      {next && (
        <button
          className={item}
          type="button"
          onClick={() => commit({ threadNextActions: { [threadId]: null } })}
        >{gt`Clear next action`}</button>
      )}
      <button className={cn(item, "justify-center bg-secondary")}>{gt`Save`}</button>
    </form>
  );
  return (
    <>
      {field(
        gt`Status`,
        status ? (
          <span className={cn("flex items-center gap-1.5", status.className)}>
            <TopStatusIcon icon={status.icon} />
            {status.label}
          </span>
        ) : (
          gt`Automatic`
        ),
        [...WorkflowStatus.literals, null].map((s) => (
          <button
            key={s ?? "auto"}
            className={item}
            onClick={() => {
              if (s === "meeting" || s === "waiting" || s === "blocked") {
                close();
                setDialog(s);
                return;
              }
              if (s && s === saved?.status) {
                close();
                return;
              }
              commit({ threadWorkflows: { [threadId]: s ? { status: s, manual: true } : null } });
            }}
          >
            {s ? (
              <TopStatusIcon
                icon={WORKFLOW_BADGES[s].icon}
                className={WORKFLOW_BADGES[s].className}
              />
            ) : (
              <ChevronsUpDownIcon className="size-3.5" />
            )}
            {s ? labels[s] : gt`Automatic`}
            {(saved?.status ?? null) === s && <CheckIcon className="ms-auto size-3.5" />}
          </button>
        )),
      )}
      {children}
      {field(gt`Effort`, next?.effort ? effortLabels[next.effort] : "–", editAction)}
      {field(
        gt`Next action`,
        <span className="wrap-anywhere leading-relaxed">{next?.text ?? gt`Add next action`}</span>,
        editAction,
        true,
      )}
      {dialog && (
        <WorkflowDialog
          initialStatus={dialog}
          thread={{ environmentId, id: threadId }}
          close={() => setDialog(null)}
        />
      )}
    </>
  );
}
