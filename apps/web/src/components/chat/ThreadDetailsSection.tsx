import * as Schema from "effect/Schema";
import { ChevronRightIcon, type LucideIcon } from "lucide-react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/utils";

export function ThreadDetailsSection({
  headingId,
  title,
  actions,
  disclosure,
  separated = true,
  showHeading = true,
  children,
  ...props
}: Omit<ComponentProps<"section">, "className" | "style" | "title" | "aria-labelledby"> & {
  headingId: string;
  title: string;
  actions?: ReactNode;
  disclosure?: { icon: LucideIcon; summary?: ReactNode } | undefined;
  separated?: boolean;
  showHeading?: boolean;
}) {
  const [open, setOpen] = useLocalStorage("scout:details:" + headingId, false, Schema.Boolean);
  const expanded = !disclosure || open;
  return (
    <section
      {...props}
      aria-labelledby={showHeading || disclosure ? headingId : undefined}
      aria-label={showHeading || disclosure ? undefined : title}
      // A row can still render nothing (a fresh draft quiets Git actions), so an empty section
      // collapses, and a divider only follows a section that has content.
      className={cn(
        "data-[slot=scout-usage]:not-has-[[data-weekly]]:has-[header:only-child]:hidden px-2 has-[>div:last-child:empty]:hidden",
        disclosure ? "py-0.5" : "pt-2 pb-2.5",
        separated && "border-border/65 [section:not(:has(>div:last-child:empty))~&]:border-t",
      )}
    >
      {disclosure ? (
        <div className="flex min-w-0 items-center">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={headingId + "-body"}
            onClick={() => setOpen(!open)}
            className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-sm hover:bg-accent focus-visible:ring-inset focus-visible:ring-1 focus-visible:ring-ring"
          >
            <disclosure.icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span id={headingId} className="shrink-0">
              {title}
            </span>
            <span className="ms-auto truncate text-xs text-muted-foreground">
              {disclosure.summary}
            </span>
            <ChevronRightIcon
              aria-hidden
              className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-90")}
            />
          </button>
          {open && actions}
        </div>
      ) : (
        <div
          className={cn(
            "mb-1 flex min-h-8 min-w-0 items-center justify-between gap-2 px-2.5",
            !showHeading && "hidden",
          )}
        >
          <h3
            id={headingId}
            className="min-w-0 truncate text-2xs font-medium text-muted-foreground select-none"
          >
            {title}
          </h3>
          {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
        </div>
      )}
      {disclosure ? (
        <div id={headingId + "-body"} hidden={!expanded} className="pb-1">
          {children}
        </div>
      ) : (
        children
      )}
    </section>
  );
}
