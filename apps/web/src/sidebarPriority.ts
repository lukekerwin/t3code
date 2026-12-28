import type { WorkView } from "./sidebarTabs";
import type { PriorityLevel } from "@t3tools/contracts/settings";

export const priorityColor = {
  P0: "text-red-500",
  P1: "text-orange-500",
  P2: "text-amber-500",
  P3: "text-muted-foreground",
} satisfies Record<PriorityLevel, string>;

export type PriorityCounts = Record<PriorityLevel, number>;

export function matchesPriority(filter: PriorityLevel | null, level: PriorityLevel = "P2") {
  return filter === null || level === filter;
}

export function countTabAttention(
  byTab: Map<string, PriorityCounts>,
  tabId: string,
  level: PriorityLevel = "P2",
) {
  let counts = byTab.get(tabId);
  if (!counts) {
    counts = { P0: 0, P1: 0, P2: 0, P3: 0 };
    byTab.set(tabId, counts);
  }
  counts[level]++;
}

export function nextAccountDate(due?: string, target?: string) {
  return !due || (target && target < due) ? target : due;
}

// Only imminent dates break a priority tie. Future work competes equally with undated work.
export function dateRank(date: string | undefined, now: string) {
  if (!date) return 0.75;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const day = new Date(date + "T00:00:00");
  if (day < start) return 0;
  if (day.getTime() === start.getTime()) return 0.25;
  start.setDate(start.getDate() + 1);
  return day.getTime() === start.getTime() ? 0.5 : 0.75;
}

// Availability changes the filter, not the priority of an unfinished thread.
export function priorityRank(level: PriorityLevel | undefined, view: WorkView) {
  const tier = { P0: 0, P1: 1, P2: 2, P3: 3 }[level ?? "P2"];
  return view === "done" ? 4 + tier : tier;
}

// Keep emergencies ahead of pinned work. Preserve the original tier for filters.
export function queueScore(
  level: PriorityLevel | undefined,
  view: WorkView,
  pinned: boolean,
  fraction: number,
) {
  const tier = priorityRank(level, view);
  if (tier === 0) return fraction;
  if (pinned && view !== "done") return 1 + (tier - 1 + fraction) / 3;
  return tier + 1 + fraction;
}

export function rankFolders<T, G extends { pinned: boolean; archived: boolean }>(
  folders: Array<{ group: G; threads: T[] }>,
  rank: ((t: T) => number) | null,
  needsYou: (t: T) => boolean,
) {
  if (!rank) return folders;
  // Each bucket already follows the ranked active list. Pinned accounts keep their order.
  const scores = new Map(
    folders.map((folder) => {
      const actionable = folder.threads.find(needsYou);
      const first = folder.threads[0];
      return [
        folder,
        actionable !== undefined ? rank(actionable) : first !== undefined ? 4 + rank(first) : 16,
      ] as const;
    }),
  );
  return folders.toSorted((a, b) => {
    if (a.group.archived !== b.group.archived)
      return Number(a.group.archived) - Number(b.group.archived);
    if (a.group.pinned || b.group.pinned) return Number(b.group.pinned) - Number(a.group.pinned);
    return (scores.get(a) ?? 16) - (scores.get(b) ?? 16);
  });
}

// Keep the whole tie-break within one priority level. Only explicit reason labels
// carry impact or commitment evidence. Never infer urgency from a thread title.
export function executionBreakdown(
  reason: string | undefined,
  due: string | undefined,
  target: string | undefined,
  now: string,
  quick: boolean,
  send: boolean,
) {
  const impact = reason?.startsWith("Customer impact:") ?? false;
  const commitment = !!due || !!reason?.startsWith("Commitment:");
  const waiting = send || !!reason?.startsWith("Waiting on us:");
  const delivery = dateRank(due, now);
  const progress = dateRank(target, now);
  const score =
    (impact ? 0 : 0.5) +
    (commitment ? 0 : 0.25) +
    delivery / 8 +
    (waiting ? 0 : 0.025) +
    (quick ? 0 : 0.01) +
    progress / 256;
  return { score, impact, commitment, delivery, waiting, quick, send, progress };
}

export function executionRank(...args: Parameters<typeof executionBreakdown>) {
  return executionBreakdown(...args).score;
}

// Positions are already in global order. Count peers before narrowing the list.
export function queueContext(
  positions: ReadonlyMap<string, number>,
  scores: ReadonlyMap<string, number>,
  created: ReadonlyMap<string, string>,
) {
  const tiers = new Map<number, number>();
  const ties = new Map<number, number>();
  const times = new Map<number, Set<string>>();
  for (const key of positions.keys()) {
    const score = scores.get(key)!;
    const tier = Math.floor(score);
    tiers.set(tier, (tiers.get(tier) ?? 0) + 1);
    ties.set(score, (ties.get(score) ?? 0) + 1);
    const dates = times.get(score) ?? new Set<string>();
    dates.add(created.get(key)!);
    times.set(score, dates);
  }
  const counts = new Map<number, number>();
  const result = new Map<string, { index: number; total: number; tie: "age" | "id" | null }>();
  for (const key of positions.keys()) {
    const score = scores.get(key)!;
    const tier = Math.floor(score);
    const index = (counts.get(tier) ?? 0) + 1;
    counts.set(tier, index);
    result.set(key, {
      index,
      total: tiers.get(tier)!,
      tie: ties.get(score) === 1 ? null : times.get(score)!.size === 1 ? "id" : "age",
    });
  }
  return result;
}
