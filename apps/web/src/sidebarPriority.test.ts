import { expect, it } from "vite-plus/test";
import {
  executionRank,
  executionBreakdown,
  queueContext,
  priorityRank,
  queueScore,
  rankFolders,
  dateRank,
  nextAccountDate,
} from "./sidebarPriority";

it("keeps waiting and working in tier and sinks only completed work", () => {
  for (const view of ["actionable", "send", "working", "waiting"] as const) {
    expect(priorityRank("P0", view)).toBe(0);
    expect(priorityRank(undefined, view)).toBe(2);
    expect(priorityRank("P3", view)).toBeLessThan(priorityRank("P0", "done"));
  }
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

it("keeps pins after active emergencies and before ordinary work, with done last", () => {
  const scores = [
    queueScore("P0", "working", false, 0.99),
    queueScore("P1", "waiting", true, 0.99),
    queueScore("P2", "send", true, 0),
    queueScore("P3", "actionable", true, 0.99),
    queueScore("P1", "actionable", false, 0),
    queueScore("P3", "waiting", false, 0.99),
    queueScore("P0", "done", true, 0),
  ];
  expect(scores).toEqual(scores.toSorted((a, b) => a - b));
  expect(new Set(scores).size).toBe(scores.length);
});
