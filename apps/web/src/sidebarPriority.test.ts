import { expect, it } from "vite-plus/test";
import {
  executionRank,
  executionBreakdown,
  queueContext,
  priorityRank,
  rankFolders,
  dateRank,
  nextAccountDate,
} from "./sidebarPriority";

it("ranks due waits with active work, preserves ties and sinks waiting then done", () => {
  const now = "2026-12-19T12:00:00Z";
  const wait = { status: "waiting", manual: false } as const;
  const scores = [
    priorityRank("P0", wait, false, now),
    priorityRank("P0", { status: "done", manual: true }, false, now),
    priorityRank("P3", null, false, now),
    priorityRank("P0", { ...wait, followUpAt: now }, false, now),
    priorityRank(undefined, null, false, now),
    priorityRank("P2", null, false, now),
  ];
  expect(scores.map((_, i) => i).sort((a, b) => scores[a]! - scores[b]!)).toEqual([
    3, 4, 5, 2, 0, 1,
  ]);
  expect(priorityRank("P0", { status: "done", manual: true }, true, now)).toBe(0);
});

it("ranks accounts by the best actionable row even below the preview and keeps pins first", () => {
  const group = { pinned: false, archived: false };
  const folders = [
    { group, threads: [0, 0, 0, 0, 3] },
    { group, threads: [1] },
    { group, threads: [0] },
    { group: { ...group, pinned: true }, threads: [] },
  ];
  expect(
    rankFolders(
      folders,
      (n) => n,
      (n) => n > 0,
    ),
  ).toEqual([folders[3], folders[1], folders[0], folders[2]]);
  expect(rankFolders(folders, null, () => true)).toBe(folders);
});

it("brings imminent work forward without penalizing work that can start early", () => {
  const now = "2026-12-19T12:00:00";
  expect(dateRank("2026-12-25", now)).toBe(dateRank(undefined, now));
  expect(dateRank("2026-12-18", now)).toBeLessThan(dateRank("2026-12-19", now));
  expect(dateRank("2026-12-20", now)).toBeLessThan(dateRank(undefined, now));
  expect(nextAccountDate("2026-12-23", "2026-12-20")).toBe("2026-12-20");
});

it("sorts P0 peer review after actionable P3 and restores priority for a live request", () => {
  const now = "2026-12-20T15:00:00Z";
  const peer = { status: "pr-review", manual: false } as const;
  expect(priorityRank("P0", peer, false, now)).toBeGreaterThan(priorityRank("P3", null, true, now));
  expect(priorityRank("P0", peer, true, now)).toBe(0);
});

it("orders work within a level without crossing priority boundaries", () => {
  const rank = (reason: string, quick = false, due?: string) =>
    executionRank(reason, due, undefined, "2026-12-22T13:00:00", quick, false);
  const scores = [
    rank("Customer impact:"),
    rank("Commitment:", false, "2026-12-22"),
    rank("Commitment:"),
    rank("Waiting on us:"),
    rank("", true),
    rank(""),
  ];
  expect(scores).toEqual(scores.toSorted((a, b) => a - b));
  expect(new Set(scores).size).toBe(scores.length);
  expect(Math.max(...scores)).toBeLessThan(1);
});

it("explains the same score used for sorting and separates targets from commitments", () => {
  const now = "2026-12-25T12:00:00";
  const target = executionBreakdown(undefined, undefined, "2026-12-24", now, true, false);
  expect(target).toMatchObject({ progress: 0, delivery: 0.75, commitment: false, quick: true });
  const due = executionBreakdown(
    "Customer impact: outage",
    "2026-12-26",
    undefined,
    now,
    false,
    true,
  );
  expect(due).toMatchObject({
    delivery: 0.5,
    impact: true,
    commitment: true,
    waiting: true,
    send: true,
  });
  expect(due.score).toBeLessThan(target.score);
});
it("counts tier positions before filtering and distinguishes stable ties", () => {
  const keys = ["a", "b", "c", "d", "e"];
  const result = queueContext(
    new Map(keys.map((k, i) => [k, i + 1])),
    new Map(keys.map((k, i) => [k, [0.1, 1.1, 1.1, 1.4, 1.4][i]!])),
    new Map(keys.map((k, i) => [k, i < 3 ? k : "same"])),
  );
  expect(result.get("a")).toEqual({ index: 1, total: 1, tie: null });
  expect(result.get("c")).toEqual({ index: 2, total: 4, tie: "age" });
  expect(result.get("e")).toEqual({ index: 4, total: 4, tie: "id" });
});
