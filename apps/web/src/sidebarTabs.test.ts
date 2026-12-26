import { makeThreadFixture } from "./test-fixtures";
import { effectiveWorkflow, threadWorkView, threadNeedsAttention } from "./sidebarTabs";
import { describe, expect, it } from "vite-plus/test";
import {
  currentNextAction,
  communicationNeeded,
  matchesAccountFocus,
  matchesWorkFilter,
  DEFAULT_SIDEBAR_TABS,
  intersectTabScope,
  resolveProjectTabs,
  resolveThreadTabId,
  workflowNeedsAttention,
} from "./sidebarTabs";

const home = "/Users/me";
const resolve = (
  workspaceRoot: string,
  overrides: Record<string, string> = {},
  homeDirectory: string | null = home,
) =>
  resolveProjectTabs({
    tabs: DEFAULT_SIDEBAR_TABS,
    overrides,
    projectKeys: ["group", "env:project"],
    workspaceRoot,
    homeDirectory: homeDirectory ?? undefined,
  });

describe("resolveProjectTabs", () => {
  it("homes client projects in Issues with Builds as a pick, and the rest in Communication", () => {
    expect(resolve("/Users/me/Projects/Clients/Baths USA")).toEqual({
      homeTabId: "issues",
      choiceTabIds: ["builds", "issues"],
    });
    expect(resolve("/Users/me/Projects/ClientsArchive")).toEqual({
      homeTabId: "communication",
      choiceTabIds: ["communication"],
    });
    expect(resolve("/Users/me/Projects/Assistant/channels/gmail")?.homeTabId).toBe("communication");
  });

  it("prefers a valid override from any project key and ignores a removed tab", () => {
    expect(resolve("/Users/me/Projects/Clients/X", { "env:project": "communication" })).toEqual({
      homeTabId: "communication",
      choiceTabIds: ["builds", "issues", "communication"],
    });
    expect(resolve("/Users/me/Projects/Clients/X", { group: "gone" })?.homeTabId).toBe("issues");
  });

  it("skips `~` folders when the server reports no home directory", () => {
    expect(resolve("/Users/me/Projects/Clients/X", {}, null)?.homeTabId).toBe("communication");
  });
});

describe("resolveThreadTabId", () => {
  const client = { homeTabId: "issues", choiceTabIds: ["builds", "issues"] };
  it("keeps a thread's picked tab while it exists, else follows its project", () => {
    expect(resolveThreadTabId(DEFAULT_SIDEBAR_TABS, { t: "builds" }, "t", client)).toBe("builds");
    expect(resolveThreadTabId(DEFAULT_SIDEBAR_TABS, { t: "gone" }, "t", client)).toBe("issues");
    expect(resolveThreadTabId(DEFAULT_SIDEBAR_TABS, {}, "t", client)).toBe("issues");
  });
});

describe("intersectTabScope", () => {
  it("narrows a project scope to the tab, treating null as every project", () => {
    const tab = new Set(["a", "b"]);
    expect(intersectTabScope(null, tab)).toBe(tab);
    expect([...(intersectTabScope(new Set(["b", "c"]), tab) ?? [])]).toEqual(["b"]);
    expect(intersectTabScope(null, null)).toBeNull();
  });
});

it("applies live thread assignments over legacy picks and honors explicit resets", () => {
  const project = { homeTabId: "issues", choiceTabIds: ["builds", "issues"] };
  const tab = (value?: string | null) =>
    resolveThreadTabId(DEFAULT_SIDEBAR_TABS, { "env:t": "builds" }, "env:t", project, value);
  expect(tab()).toBe("builds");
  expect(tab("communication")).toBe("communication");
  expect(tab(null)).toBe("issues");
});

it("counts external waits only from their follow-up and keeps review actionable after reading", () => {
  const now = "2026-12-19T15:00:00Z";
  const waiting = { status: "waiting", manual: true, reason: "Customer reply" } as const;
  expect(workflowNeedsAttention(waiting, now)).toBe(false);
  expect(workflowNeedsAttention({ ...waiting, followUpAt: "2026-12-19T10:01:00-05:00" }, now)).toBe(
    false,
  );
  expect(workflowNeedsAttention({ ...waiting, followUpAt: "2026-12-19T10:00:00-05:00" }, now)).toBe(
    true,
  );
  for (const status of ["input", "review", "blocked", "done", "working", "backlog"] as const)
    expect(workflowNeedsAttention({ status, manual: false }, now)).toBe(
      ["input", "review", "blocked"].includes(status),
    );
});

it("a saved Done cannot suppress approval, and snooze suppresses review counts", () => {
  const now = "2026-12-19T15:00:00Z";
  const thread = makeThreadFixture();
  expect(
    threadNeedsAttention({ ...thread, hasPendingApprovals: true }, null, now, {
      status: "done",
      manual: true,
    }),
  ).toBe(true);
  expect(
    threadNeedsAttention({ ...thread, snoozedUntil: "2026-12-20T15:00:00Z" }, null, now, {
      status: "review",
      manual: false,
    }),
  ).toBe(false);
});

it("distinguishes peer review from user review and keeps runtime requests visible", () => {
  const now = "2026-12-20T15:00:00Z";
  const thread = makeThreadFixture();
  const peer = { status: "pr-review", manual: false } as const;
  const view = (workflow: import("@t3tools/contracts/settings").ThreadWorkflow) =>
    threadWorkView(thread, null, now, workflow);
  expect(view(peer)).toEqual({ view: "waiting", attention: false });
  expect(view({ ...peer, status: "review" })).toEqual({ view: "actionable", attention: true });
  expect(view({ ...peer, status: "waiting", followUpAt: now })).toEqual({
    view: "actionable",
    attention: true,
  });
  expect(view({ ...peer, status: "backlog" })).toEqual({ view: "actionable", attention: false });
  expect(view({ ...peer, status: "done" }).view).toBe("done");
  expect(threadWorkView({ ...thread, hasPendingApprovals: true }, null, now, peer)).toEqual({
    view: "actionable",
    attention: true,
  });
  expect(threadWorkView({ ...thread, remoteWorking: true }, null, now, peer).view).toBe("working");
});

it("resurfaces actionable PR changes, respecting manual locks and unrelated links", () => {
  const peer = { status: "pr-review", manual: false } as const;
  const link = {
    source: "created",
    host: "example.org",
    repository: "a/b",
    number: 1,
    url: "https://example.org/a/b/pull/1",
    linkedAt: "2026-12-19T00:00:00Z",
    stack: null,
    snapshot: {
      state: "open",
      title: "Update",
      headBranch: "feature",
      baseBranch: "main",
      isDraft: false,
      updatedAt: null,
      syncedAt: "2026-12-20T00:00:00Z",
      reviewDecision: "review-required",
    },
  } as const;
  expect(effectiveWorkflow({ pullRequests: [link] }, null)).toEqual(peer);
  expect(effectiveWorkflow({ pullRequests: [{ ...link, source: "manual" }] }, null)).toBeNull();
  for (const update of [
    { reviewDecision: "approved" },
    { reviewDecision: "changes-requested" },
    { checksState: "failing" },
    { mergeability: "conflicting" },
    { state: "merged" },
    { state: "closed" },
  ] as const) {
    const thread = { pullRequests: [{ ...link, snapshot: { ...link.snapshot, ...update } }] };
    expect(effectiveWorkflow(thread, peer)?.status).toBe("review");
    expect(effectiveWorkflow(thread, { ...peer, manual: true })?.status).toBe("pr-review");
    expect(effectiveWorkflow(thread, { ...peer, status: "input" })?.status).toBe("input");
  }
});

it("only shows current actionable handoffs and isolates quick wins", () => {
  const thread = { latestUserMessageAt: "2026-12-20T10:00:00Z" };
  const action = {
    text: "Pick a meeting time",
    effort: "under-2",
    updatedAt: "2026-12-20T11:00:00Z",
  } as const;
  expect(currentNextAction(thread, action, "actionable")).toBe(action);
  expect(
    currentNextAction(
      { ...thread, latestUserMessageAt: "2026-12-20T12:00:00Z" },
      action,
      "actionable",
    ),
  ).toBeNull();
  expect(currentNextAction(thread, action, "waiting")).toBeNull();
  expect(currentNextAction(thread, action, "all")).toBeNull();
  expect(matchesWorkFilter("quick", "actionable", true)).toBe(true);
  expect(matchesWorkFilter("quick", "actionable", false)).toBe(false);
  expect(matchesWorkFilter("quick", "waiting", true)).toBe(false);
  expect(matchesWorkFilter("open", "actionable", false)).toBe(true);
  expect(matchesWorkFilter("all", "waiting", false)).toBe(true);
});

it("keeps personal sends in attention, Actionable and eligible Quick Wins while live approvals take precedence", () => {
  const thread = makeThreadFixture();
  const now = "2026-12-20T19:00:00Z";
  const workflow = { status: "send", manual: false } as const;
  const { view, attention } = threadWorkView(thread, now, now, workflow);
  expect(attention).toBe(true);
  expect(view).toBe("send");
  expect(matchesWorkFilter("send", view, false)).toBe(true);
  expect(matchesWorkFilter("open", view, false)).toBe(true);
  expect(matchesWorkFilter("quick", view, true)).toBe(true);
  expect(matchesWorkFilter("quick", view, false)).toBe(false);
  expect(matchesWorkFilter("waiting", view, true)).toBe(false);
  expect(matchesWorkFilter("send", "actionable", true)).toBe(false);
  expect(
    currentNextAction(
      { latestUserMessageAt: null },
      { text: "Reply in Plain", effort: "under-2", updatedAt: now },
      view,
    )?.text,
  ).toBe("Reply in Plain");
  expect(threadWorkView({ ...thread, hasPendingApprovals: true }, null, now, workflow).view).toBe(
    "actionable",
  );
});

it("finds communication across work types without resurfacing waits", () => {
  expect(communicationNeeded("send")).toBe(true);
  expect(communicationNeeded("actionable", "Approve Slack reply to JP")).toBe(true);
  expect(communicationNeeded("actionable", "Review pricing")).toBe(false);
  expect(communicationNeeded("waiting", "Email customer")).toBe(false);
  expect(communicationNeeded("all", "Send email")).toBe(false);
});
it("keeps global urgent work in account focus", () => {
  const members = new Set(["a:1"]);
  expect(matchesAccountFocus(members, "a:1", false)).toBe(true);
  expect(matchesAccountFocus(members, "b:1", false)).toBe(false);
  expect(matchesAccountFocus(members, "b:1", true)).toBe(true);
});

it("keeps meeting work in Waiting until the specific occurrence starts", () => {
  const meeting = {
    status: "meeting",
    manual: false,
    reason: "Discuss scope",
    followUpAt: "2026-12-22T15:00:00-05:00",
  } as const;
  const row = makeThreadFixture();
  expect(threadWorkView(row, null, "2026-12-22T19:59:00Z", meeting)).toEqual({
    view: "waiting",
    attention: false,
  });
  expect(threadWorkView(row, null, "2026-12-22T20:00:00Z", meeting)).toEqual({
    view: "actionable",
    attention: true,
  });
});

it("keeps open work through transitions and hides snoozed and settled rows", () => {
  const now = "2026-12-25T16:00:00Z";
  const row = makeThreadFixture();
  for (const status of ["working", "done", "waiting", "review", "send", "pr-review"] as const) {
    const { view } = threadWorkView(row, null, now, { status, manual: false });
    expect(matchesWorkFilter("open", view, false)).toBe(true);
  }
  for (const thread of [
    { ...row, settledOverride: "settled" as const },
    { ...row, snoozedUntil: "2026-12-28T14:00:00Z" },
    { ...row, archivedAt: now },
  ]) {
    expect(matchesWorkFilter("open", threadWorkView(thread, null, now).view, false)).toBe(false);
  }
  expect(matchesWorkFilter("quick", "working", true)).toBe(false);
});

it("filters by availability independently of open queue membership", () => {
  for (const view of ["working", "done", "waiting", "actionable", "send"] as const) {
    expect(matchesWorkFilter("open", view, false)).toBe(true);
    expect(matchesWorkFilter("actionable", view, false)).toBe(
      view === "actionable" || view === "send",
    );
  }
});
