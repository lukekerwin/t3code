import {
  createSdkMcpServer,
  tool,
  type McpServerConfig,
  type Query,
  type Options,
  resolveSettings,
} from "@anthropic-ai/claude-agent-sdk";
import * as NodeOS from "node:os";
import { z } from "zod";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const decodeConfig = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const names = ["betterstack", "plain", "langsmith"] as const;
type Name = (typeof names)[number];
type Servers = Record<string, McpServerConfig>;
type Runtime = Pick<Query, "setMcpServers" | "mcpServerStatus">;
const config = z.object({
  mcpServers: z.object({
    betterstack: z.object({
      type: z.literal("http"),
      url: z.string(),
      alwaysLoad: z.boolean().default(false),
    }),
    langsmith: z.object({ type: z.literal("http"), url: z.string() }),
    plain: z.object({ command: z.literal("npx"), args: z.array(z.string()) }),
  }),
});

// Only the shared Personal client configuration is trusted for dynamic registration.
// Never promote an arbitrary repository's stdio command to a host-supplied SDK server.
export const clientIntegrations = Effect.fn("clientIntegrations")(function* (options: Options) {
  const cwd = options.cwd;
  if (
    !cwd ||
    !options.mcpServers?.["t3-code"] ||
    options.strictMcpConfig ||
    typeof options.settings === "string" ||
    options.mcpServers.integrations
  )
    return;
  const path = yield* Path.Path;
  const home = NodeOS.homedir();
  if (path.dirname(cwd) !== path.join(home, "Projects", "Clients")) return;
  const fs = yield* FileSystem.FileSystem;
  const shared = path.join(home, "Projects", "command_center", ".mcp.json");
  if ((yield* fs.realPath(path.join(cwd, ".mcp.json"))) !== shared) return;
  const decoded = yield* decodeConfig(yield* fs.readFileString(shared));
  const parsed = config.safeParse(decoded);
  if (!parsed.success) return;
  const settings = options.settings;
  const { effective } = yield* Effect.tryPromise({
    try: () => resolveSettings({ cwd }),
    catch: () => "settings unavailable" as const,
  });
  const disabled = [
    ...(effective.disabledMcpjsonServers ?? []),
    ...(options.settings?.disabledMcpjsonServers ?? []),
  ];
  return Object.fromEntries(
    names
      .filter(
        (name) =>
          !disabled.includes(name) &&
          !options.mcpServers?.[name] &&
          ![...(settings?.deniedMcpServers ?? []), ...(effective.deniedMcpServers ?? [])].some(
            (rule) => "serverName" in rule && rule.serverName === name,
          ),
      )
      .map((name) => [name, parsed.data.mcpServers[name]]),
  );
});

export function integrationLoader(base: Servers, deferred: Servers) {
  let runtime: Runtime | undefined;
  const active = { ...base };
  let queue = Promise.resolve();
  const load = (name: Name) => {
    const task = queue
      .then(async () => {
        if (!runtime || !deferred[name]) return false;
        if (!active[name]) {
          const result = await runtime.setMcpServers({ ...active, [name]: deferred[name] });
          if (Object.hasOwn(result.errors, name)) return false;
          active[name] = deferred[name];
        }
        const ready = (await runtime.mcpServerStatus()).some(
          (s) => s.name === name && s.status === "connected" && s.tools?.length,
        );
        if (!ready) delete active[name];
        return ready;
      })
      .catch(() => false);
    queue = task.then(() => {});
    return task;
  };
  const server = createSdkMcpServer({
    name: "integrations",
    tools: [
      tool(
        "t3_load_integration",
        "Load a client integration in this session before using its tools. Plain for support, Better Stack for logs, LangSmith for traces.",
        { name: z.enum(names) },
        async ({ name }) => {
          const ok = await load(name);
          return {
            isError: !ok,
            content: [
              {
                type: "text" as const,
                text: ok
                  ? `${name} connected. Search for mcp__${name}__ tools now.`
                  : `${name} unavailable. Check access or retry.`,
              },
            ],
          };
        },
      ),
    ],
  });
  active.integrations = server;
  return {
    load,
    attach: (query: Runtime) => {
      runtime = query;
      return { ...active };
    },
  };
}

export function integrationOptions(
  options: Options,
  deferred: Servers,
): Pick<Options, "settings" | "allowedTools" | "systemPrompt"> {
  const prompt = options.systemPrompt;
  if (
    typeof options.settings === "string" ||
    !prompt ||
    typeof prompt === "string" ||
    Array.isArray(prompt) ||
    prompt.type !== "preset"
  )
    return options;
  return {
    ...options,
    settings: {
      ...options.settings,
      disabledMcpjsonServers: [
        ...(options.settings?.disabledMcpjsonServers ?? []),
        ...Object.keys(deferred),
      ],
    },
    allowedTools: [...(options.allowedTools ?? []), "mcp__integrations__t3_load_integration"],
    systemPrompt: {
      ...prompt,
      append:
        (prompt.append ?? "") +
        "\nClient tools on demand: before using " +
        Object.keys(deferred).join(", ") +
        " call mcp__integrations__t3_load_integration with name (plain for support, betterstack for logs, langsmith for traces). Use ToolSearch to find the loader and newly available tools. Load only when needed. Existing approval and access rules still apply.",
    },
  };
}

// Session-only limits keep the source files and skill bodies available on demand.
export function leanClaudeOptions(options: Options): Pick<Options, "settings" | "systemPrompt"> {
  const prompt = options.systemPrompt;
  const settings = options.settings;
  if (
    !options.mcpServers?.["t3-code"] ||
    typeof settings === "string" ||
    !prompt ||
    typeof prompt === "string" ||
    Array.isArray(prompt) ||
    prompt.type !== "preset"
  )
    return options;
  const voice = NodeOS.homedir() + "/.claude/voice.md";
  return {
    settings: {
      ...settings,
      skillListingMaxDescChars: settings?.skillListingMaxDescChars ?? 120,
      claudeMdExcludes: [...new Set([...(settings?.claudeMdExcludes ?? []), voice])],
    },
    systemPrompt: {
      ...prompt,
      append:
        (prompt.append ?? "") +
        "\nBefore drafting or revising anything under Luke’s name, read ~/.claude/voice.md once per context if available. Keep CLAUDE.md email rules. Skill descriptions are abbreviated. Load the relevant full skill before following it.",
    },
  };
}
