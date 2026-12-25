import { useState, type ReactNode } from "react";
import { CheckIcon, ChevronsUpDownIcon, LayersIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useOrderWhileOpen } from "~/hooks/useOrderWhileOpen";
import { priorityColor } from "~/sidebarPriority";
import {
  Combobox,
  ComboboxList,
  ComboboxEmpty,
  ComboboxPopup,
  ComboboxTrigger,
  ComboboxSearchInput,
  ComboboxItem,
} from "../ui/combobox";

export function accountCounts() {
  return { open: 0, attention: 0, P0: 0, P1: 0, builds: 0, issues: 0, communication: 0 };
}
type Counts = ReturnType<typeof accountCounts>;
export function countAccountThread(
  counts: Counts,
  tab: string | null,
  attention: boolean,
  level: string | undefined,
) {
  counts.open++;
  if (tab === "builds" || tab === "issues" || tab === "communication") counts[tab]++;
  if (attention) {
    counts.attention++;
    if (level === "P0" || level === "P1") counts[level]++;
  }
}
type Row = { key: string; name: string; icon: ReactNode; counts: Counts };
export function AccountFocus({
  accounts,
  value,
  onChange,
}: {
  accounts: Row[];
  value: string;
  onChange: (key: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const sorted = accounts.toSorted(
    (a, b) =>
      b.counts.P0 - a.counts.P0 ||
      b.counts.P1 - a.counts.P1 ||
      b.counts.attention - a.counts.attention ||
      a.name.localeCompare(b.name),
  );
  const rows = useOrderWhileOpen(sorted, (row) => row.key, open);
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const selected = byKey.get(value);
  const reset = gt`All accounts`;
  const label = (key: string) => byKey.get(key)?.name ?? reset;
  return (
    <Combobox
      items={["", ...byKey.keys()]}
      value={value}
      itemToStringLabel={label}
      open={open}
      onOpenChange={setOpen}
      autoHighlight
      onValueChange={(key) => {
        if (key !== null) onChange(key);
      }}
    >
      <ComboboxTrigger
        aria-label={gt`Account focus` + " · " + (selected?.name ?? reset)}
        className="min-w-0 flex-1 cursor-pointer"
      >
        <span className="flex h-7 min-w-0 items-center gap-2 rounded-md bg-accent/60 px-2 text-xs hover:bg-accent">
          {selected?.icon ?? <LayersIcon className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="truncate">{selected?.name ?? gt`Account focus`}</span>
          <span className="ml-auto shrink-0 text-2xs tabular-nums text-muted-foreground">
            {selected ? gt`+ P0` : rows.length}
          </span>
          <ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </span>
      </ComboboxTrigger>
      <ComboboxPopup
        aria-label={gt`Account focus`}
        className="w-[min(22rem,var(--available-width))]"
        collisionAvoidance={{ side: "flip", align: "shift" }}
      >
        <ComboboxSearchInput placeholder={gt`Search accounts`} />
        <ComboboxEmpty>{gt`No matching accounts`}</ComboboxEmpty>
        <ComboboxList>
          {(key: string) => {
            const row = byKey.get(key);
            const c = row?.counts;
            return (
              <ComboboxItem key={key} value={key}>
                {row?.icon ?? <LayersIcon className="size-4" />}
                <div className="min-w-0 flex-1 py-1 text-xs tabular-nums">
                  <div className="flex items-center gap-1.5">
                    <span className="min-w-0 truncate font-medium">{label(key)}</span>
                    {key === value && <CheckIcon className="size-3" />}
                    {c && (
                      <span className="ml-auto shrink-0 text-muted-foreground">
                        {c.open} {gt`open`}
                      </span>
                    )}
                  </div>
                  {c && c.open > 0 && (
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-2xs text-muted-foreground">
                      <span>
                        {gt`Builds`} {c.builds}
                      </span>
                      <span>
                        {gt`Issues`} {c.issues}
                      </span>
                      <span>
                        {gt`Communication`} {c.communication}
                      </span>
                    </div>
                  )}
                  {c && c.open > 0 && (
                    <div className="mt-0.5 flex items-center gap-2 text-2xs">
                      <span className={c.attention ? "font-medium" : "text-muted-foreground"}>
                        {gt`Needs you`} · {c.attention}
                      </span>
                      {c.P0 > 0 && <span className={priorityColor.P0}>P0 · {c.P0}</span>}
                      {c.P1 > 0 && <span className={priorityColor.P1}>P1 · {c.P1}</span>}
                    </div>
                  )}
                </div>
              </ComboboxItem>
            );
          }}
        </ComboboxList>
        <div className="shrink-0 border-t border-border/60 px-3 py-2 text-2xs text-muted-foreground">{gt`Focus includes actionable P0s from other accounts.`}</div>
      </ComboboxPopup>
    </Combobox>
  );
}
