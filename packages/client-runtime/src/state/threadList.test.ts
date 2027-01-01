import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import {
  queueTopic,
  globalQueuePositions,
  isBackgroundReference,
  partitionThreadList,
} from "./threadList.ts";

function shell(
  id: string,
  snoozedUntil: string | null,
  snoozedAt: string | null = null,
): EnvironmentThreadShell {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env-a"),
    projectId: ProjectId.make("project-a"),
    title: id,
    updatedAt: "2026-04-10T00:00:00.000Z",
    archivedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    snoozedUntil,
    snoozedAt,
  };
  return thread as EnvironmentThreadShell;
}

describe("partitionThreadList", () => {
  it("orders snoozed threads by wake time, missing or invalid wakes first, undated ties in input order", () => {
    const partition = partitionThreadList({
      threads: [
        shell("late", "2026-04-12T09:00:00.000Z"),
        shell("tie-a", "2026-04-11T09:00:00.000Z"),
        shell("invalid", "not a date"),
        shell("early", "2026-04-10T13:00:00.000Z"),
        shell("tie-b", "2026-04-11T09:00:00.000Z"),
        shell("missing", null),
      ],
      now: "2026-04-10T12:00:00.000Z",
      overrideThread: (thread) => ({ section: "snoozed", thread }),
    });

    expect(partition.snoozedThreads.map((thread) => thread.id)).toEqual([
      "invalid",
      "missing",
      "early",
      "tie-a",
      "tie-b",
      "late",
    ]);
  });

  it("orders equal wake times by most recently snoozed first", () => {
    const indefinitely = "9999-12-31T23:59:59.000Z";
    const partition = partitionThreadList({
      threads: [
        shell("forever-old", indefinitely, "2026-04-08T09:00:00.000Z"),
        shell("tie-old", "2026-04-11T09:00:00.000Z", "2026-04-09T09:00:00.000Z"),
        shell("forever-new", indefinitely, "2026-04-10T09:00:00.000Z"),
        shell("tie-unknown", "2026-04-11T09:00:00.000Z"),
        shell("tie-new", "2026-04-11T09:00:00.000Z", "2026-04-10T10:00:00.000Z"),
        shell("forever-mid", indefinitely, "2026-04-09T09:00:00.000Z"),
      ],
      now: "2026-04-10T12:00:00.000Z",
      overrideThread: (thread) => ({ section: "snoozed", thread }),
    });

    expect(partition.snoozedThreads.map((thread) => thread.id)).toEqual([
      "tie-new",
      "tie-old",
      "tie-unknown",
      "forever-new",
      "forever-mid",
      "forever-old",
    ]);
  });
});

it("preserves global positions across filtered subsets and breaks ties consistently", () => {
  const rows = ["c", "b", "a"].map((key) => ({
    key,
    score: key === "c" ? 0 : 1,
    createdAt: "2026-12-25",
  }));
  const positions = globalQueuePositions(rows);
  expect([...positions]).toEqual([
    ["c", 1],
    ["a", 2],
    ["b", 3],
  ]);
  expect(globalQueuePositions(rows.reverse()).get("b")).toBe(3);
});
it("only parks quiet Assistant references and releases them on new attention", () => {
  const ref = {
    assistant: true,
    attention: false,
    hasAction: false,
    assigned: false,
    view: "actionable",
  };
  expect(isBackgroundReference(ref)).toBe(true);
  for (const change of [
    { assistant: false },
    { attention: true },
    { assigned: true },
    { hasAction: true },
    { view: "send" },
    { view: "waiting" },
    { view: "all" },
  ])
    expect(isBackgroundReference({ ...ref, ...change })).toBe(false);
});

it("strips only recognized source and exact account prefixes from queue topics", () => {
  expect(queueTopic("[Prep] Client: onboarding kickoff", "Client")).toBe("Onboarding kickoff");
  expect(queueTopic("i360 workflow", null)).toBe("i360 workflow");
  expect(queueTopic("[Build] SageHome: RCS + scheduler", "SageHome")).toBe("RCS + scheduler");
  expect(queueTopic("[Slack] Long Home | Reply", "Long Home")).toBe("Reply");
  expect(queueTopic("Long Home Services: Reply", "Long Home")).toBe("Long Home Services: Reply");
  expect(queueTopic("[Urgent] Review", "Review")).toBe("[Urgent] Review");
  expect(queueTopic("SageHome:", "SageHome")).toBe("SageHome:");
  expect(queueTopic("[Linear] Fix integration", null)).toBe("Fix integration");
});
