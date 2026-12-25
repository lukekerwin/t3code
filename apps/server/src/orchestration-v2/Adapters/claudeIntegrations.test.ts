import { describe, it, expect } from "vite-plus/test";
import { integrationLoader, integrationOptions } from "./claudeIntegrations.ts";
const server = { type: "http", url: "https://example.invalid" } as const;
const base = { "t3-code": server, core: server };
const deferred = { plain: server, langsmith: server };
describe("client integrations", () => {
  it("adds servers once in order and keeps the loader and base on every update", async () => {
    const updates: string[][] = [];
    const loader = integrationLoader(base, deferred);
    loader.attach({
      setMcpServers: async (servers) => {
        updates.push(Object.keys(servers));
        return { added: [], removed: [], errors: {} };
      },
      mcpServerStatus: async () =>
        Object.keys(deferred).map((name) => ({
          name,
          status: "connected" as const,
          tools: [{ name: "test" }],
        })),
    });
    expect(
      await Promise.all([
        loader.load("plain"),
        loader.load("langsmith"),
        loader.load("plain"),
        loader.load("betterstack"),
      ]),
    ).toEqual([true, true, true, false]);
    expect(updates).toEqual([
      ["t3-code", "core", "integrations", "plain"],
      ["t3-code", "core", "integrations", "plain", "langsmith"],
    ]);
    expect(Object.keys(base)).toEqual(["t3-code", "core"]);
    expect(
      Object.keys(
        integrationLoader(base, deferred).attach({
          setMcpServers: async () => ({ added: [], removed: [], errors: {} }),
          mcpServerStatus: async () => [],
        }),
      ),
    ).toEqual(["t3-code", "core", "integrations"]);
  });
  it("permits retries without reporting failed registrations as loaded", async () => {
    let failed = true;
    const loader = integrationLoader(base, deferred);
    loader.attach({
      setMcpServers: async () => {
        if (failed) throw new Error("unavailable");
        return { added: [], removed: [], errors: {} };
      },
      mcpServerStatus: async () => [
        { name: "plain", status: "connected", tools: [{ name: "test" }] },
      ],
    });
    expect(await loader.load("plain")).toBe(false);
    failed = false;
    expect(await loader.load("plain")).toBe(true);
  });
  it("preserves prior settings and grants only the loader", () => {
    const opts = integrationOptions(
      {
        settings: { disabledMcpjsonServers: ["off"] },
        allowedTools: ["Read"],
        systemPrompt: { type: "preset", preset: "claude_code", append: "Existing" },
      },
      deferred,
    );
    expect(opts.settings).toEqual({ disabledMcpjsonServers: ["off", "plain", "langsmith"] });
    expect(opts.allowedTools).toEqual(["Read", "mcp__integrations__t3_load_integration"]);
    expect(opts.systemPrompt).toMatchObject({ append: expect.stringContaining("Existing") });
  });
});
