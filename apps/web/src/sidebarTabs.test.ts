import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SIDEBAR_TABS,
  intersectTabScope,
  resolveProjectTabs,
  resolveThreadTabId,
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
