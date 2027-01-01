import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { useGT } from "gt-react";
import { effortLabels } from "../../sidebarTabs";
import { ActionEffort, WorkflowStatus } from "@t3tools/contracts/settings";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Button } from "../ui/button";

export function workflowLabels(gt: ReturnType<typeof useGT>) {
  return {
    backlog: gt`Backlog`,
    working: gt`Working`,
    input: gt`Input`,
    review: gt`Review`,
    send: gt`Send`,
    "pr-review": gt`PR Review`,
    meeting: gt`Meeting`,
    waiting: gt`Waiting`,
    blocked: gt`Blocked`,
    done: gt`Done`,
  };
}

export function WorkflowDialog({
  thread,
  initialStatus,
  close,
}: {
  thread: { environmentId: EnvironmentId; id: string };
  initialStatus?: WorkflowStatus;
  close: () => void;
}) {
  const gt = useGT();
  const current = useEnvironmentSettings(
    thread.environmentId,
    (s) => s.threadWorkflows?.[thread.id],
  );
  const action = useEnvironmentSettings(
    thread.environmentId,
    (s) => s.threadNextActions?.[thread.id],
  );
  const due = useEnvironmentSettings(thread.environmentId, (s) => s.threadDueDates?.[thread.id]);
  const target = useEnvironmentSettings(thread.environmentId, (s) => s.threadTargets?.[thread.id]);
  const save = useUpdateEnvironmentSettings(thread.environmentId);
  const [status, setStatus] = useState<WorkflowStatus | "automatic">(
    initialStatus ?? current?.status ?? "automatic",
  );
  const [saving, setSaving] = useState(false);
  const needsReason = status === "meeting" || status === "waiting" || status === "blocked";
  const date = current?.followUpAt ? new Date(current.followUpAt) : null;
  const local = date
    ? new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    : "";
  const labels = workflowLabels(gt);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup>
        <DialogTitle>{gt`Work status`}</DialogTitle>
        <form
          className="mt-3 grid gap-3 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const text = String(data.get("action") ?? "").trim();
            const effort = ActionEffort.literals.find((v) => v === data.get("effort")) ?? null;
            const reason = String(data.get("reason") ?? "").trim();
            const at = String(data.get("followUpAt") ?? "");
            if (needsReason && !reason) return;
            const dueDate = String(data.get("due") ?? "");
            const targetDate = String(data.get("target") ?? "");
            const changed =
              status !== (current?.status ?? "automatic") ||
              (needsReason && reason !== (current?.reason ?? "")) ||
              at !== local;
            setSaving(true);
            save(
              {
                ...(text !== (action?.text ?? "") || effort !== (action?.effort ?? null)
                  ? {
                      threadNextActions: {
                        [thread.id]: text
                          ? {
                              text,
                              effort,
                              ...(text === action?.text && action.detail
                                ? { detail: action.detail }
                                : {}),
                              updatedAt: new Date().toISOString(),
                            }
                          : null,
                      },
                    }
                  : {}),
                ...(dueDate !== (due?.date ?? "")
                  ? {
                      threadDueDates: {
                        [thread.id]: dueDate ? { date: dueDate, manual: true } : null,
                      },
                    }
                  : {}),
                ...(targetDate !== (target?.date ?? "")
                  ? {
                      threadTargets: {
                        [thread.id]: targetDate ? { date: targetDate, manual: true } : null,
                      },
                    }
                  : {}),
                ...(changed
                  ? {
                      threadWorkflows: {
                        [thread.id]:
                          status === "automatic"
                            ? null
                            : {
                                status,
                                manual: true,
                                ...(reason ? { reason } : {}),
                                ...(at ? { followUpAt: new Date(at).toISOString() } : {}),
                              },
                      },
                    }
                  : {}),
              },
              { onSaved: close, onFailed: () => setSaving(false) },
            );
          }}
        >
          <label>
            {gt`Status`}
            <select
              className="block w-full rounded border bg-background p-2"
              value={status}
              onChange={(e) =>
                setStatus(WorkflowStatus.literals.find((s) => s === e.target.value) ?? "automatic")
              }
            >
              <option value="automatic">{gt`Automatic`}</option>
              {WorkflowStatus.literals.map((s) => (
                <option key={s} value={s}>
                  {labels[s]}
                </option>
              ))}
            </select>
          </label>
          <p className="text-muted-foreground">{gt`Automatic clears the saved status. Agents update any status as work changes. Live activity takes priority.`}</p>
          <div className="flex gap-2">
            <label className="min-w-0 flex-1">
              {gt`Next action`}
              <input
                className="block w-full rounded border bg-background p-2"
                name="action"
                maxLength={100}
                defaultValue={action?.text ?? ""}
              />
            </label>
            <label>
              {gt`Your time`}
              <select
                className="block w-full rounded border bg-background p-2"
                name="effort"
                defaultValue={action?.effort ?? ""}
              >
                <option value="">–</option>
                {ActionEffort.literals.map((v) => (
                  <option key={v} value={v}>
                    {effortLabels[v]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label>
              {gt`Due date`}
              <input
                className="block w-full rounded border bg-background p-2"
                type="date"
                name="due"
                defaultValue={due?.date ?? ""}
              />
            </label>
            <label>
              {gt`Progress target`}
              <input
                className="block w-full rounded border bg-background p-2"
                type="date"
                name="target"
                defaultValue={target?.date ?? ""}
              />
            </label>
          </div>
          <p className="text-muted-foreground">{gt`Work can start now. Agents can revise these dates when milestones or confirmed commitments change.`}</p>
          {needsReason && (
            <label>
              {gt`Reason`}
              <input
                className="block w-full rounded border p-2"
                required
                pattern=".*\S.*"
                maxLength={240}
                name="reason"
                defaultValue={current?.reason ?? ""}
              />
            </label>
          )}
          {(status === "waiting" || status === "meeting") && (
            <label>
              {status === "meeting"
                ? gt`Meeting start (local time)`
                : gt`Follow up at (optional, local time)`}
              <input
                className="block w-full rounded border p-2"
                type="datetime-local"
                required={status === "meeting"}
                name="followUpAt"
                defaultValue={local}
              />
            </label>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>{gt`Cancel`}</Button>
            <Button disabled={saving} type="submit">{gt`Save`}</Button>
          </div>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
