// After T3 Code's AgentMcpServers.ts. See licenses/t3code.txt.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Provider } from "../agents";
import { isServerInput, type FoundServer, type McpInputValue, type McpServerInput } from "../mcp";

/** The files in which the agents keep their own MCP servers. */
export type AgentConfigs = Record<Provider, string>;
export const agentConfigs = (env = process.env, home = homedir()): AgentConfigs => ({
  // Without the variable Claude keeps this file beside its folder, not in it.
  claude: join(env.CLAUDE_CONFIG_DIR || home, ".claude.json"),
  codex: join(env.CODEX_HOME || join(home, ".codex"), "config.toml"),
});

type Table = Record<string, unknown>;
const table = (value: unknown): Table =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Table) : {};
const texts = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

// Only a plain reference comes along. A default in it, or other text beside it, can be the secret.
const reference = /^(?:(?:Bearer|Basic|Token) )?\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;
const values = (record: unknown): McpInputValue[] =>
  Object.entries(table(record)).flatMap(([name, value]) =>
    typeof value !== "string"
      ? []
      : [value === "" || reference.test(value) ? { name, value } : { name, set: "" }],
  );
/** The first value of each name, whose case does not count. */
const unique = (list: McpInputValue[]) =>
  list.filter(
    ({ name }, index) =>
      list.findIndex((other) => other.name.toLowerCase() === name.toLowerCase()) === index,
  );
const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/[_-]{2,}/g, "-")
    .replace(/^[^a-z]+|[_-]+$/g, "")
    .slice(0, 48);

function found(
  agent: Provider,
  name: string,
  entry: Table,
  known: string[],
  given: McpInputValue[],
  project?: string,
): FoundServer[] {
  const dropped = Object.keys(entry).filter((key) => !known.includes(key));
  const url = typeof entry.url === "string" ? URL.parse(entry.url) : null;
  if (url && (url.username || url.password)) {
    url.username = url.password = "";
    dropped.push("the credentials in the URL");
  }
  const server = {
    name: slug(name),
    ...(project === undefined ? {} : { project }),
    transport:
      typeof entry.command === "string"
        ? { type: "stdio", command: entry.command, args: texts(entry.args), env: unique(given) }
        : { type: "http", url: url?.href, headers: unique(given) },
  };
  if (!isServerInput(server)) return [];
  if (JSON.stringify([entry.command, entry.args, entry.url]).includes("${"))
    dropped.push("variables outside " + (url ? "headers" : "the environment"));
  return [{ agents: [agent], server, dropped }];
}

const claudeKeys = ["type", "command", "args", "env", "url", "headers"];
/** The servers in `.claude.json`: the user's, then those of each folder that is a project here. */
export function claudeServers(text: string, projects: string[]): FoundServer[] {
  const file = table(JSON.parse(text));
  const key = (path: string) =>
    process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
  const byFolder = new Map(projects.map((project) => [key(project), project]));
  const read = (servers: unknown, project?: string) =>
    Object.entries(table(servers)).flatMap(([name, value]) => {
      const entry = table(value);
      // The agents get command and streamable HTTP servers only.
      if (entry.type === "sse" || entry.type === "ws") return [];
      return found(
        "claude",
        name,
        entry,
        claudeKeys,
        values(typeof entry.command === "string" ? entry.env : entry.headers),
        project,
      );
    });
  return [
    ...read(file.mcpServers),
    ...Object.entries(table(file.projects)).flatMap(([folder, state]) => {
      const project = byFolder.get(key(folder));
      return project === undefined ? [] : read(table(state).mcpServers, project);
    }),
  ];
}

const codexKeys = [
  ...["command", "args", "env", "env_vars", "url"],
  ...["bearer_token_env_var", "http_headers", "env_http_headers", "enabled"],
];
/** The `[mcp_servers]` tables in Codex's `config.toml`. */
export function codexServers(text: string): FoundServer[] {
  return Object.entries(table(table(Bun.TOML.parse(text)).mcp_servers)).flatMap(([name, value]) => {
    const entry = table(value);
    // Codex skips a variable that is not set. The empty default does the same here.
    const passed = (Array.isArray(entry.env_vars) ? entry.env_vars : []).flatMap((item) => {
      const variable = typeof item === "string" ? item : table(item).name;
      return typeof variable === "string" ? [{ name: variable, value: `\${${variable}:-}` }] : [];
    });
    const bearer = entry.bearer_token_env_var;
    const given =
      typeof entry.command === "string"
        ? [...values(entry.env), ...passed]
        : [
            ...values(entry.http_headers),
            ...(typeof bearer === "string"
              ? [{ name: "Authorization", value: `Bearer \${${bearer}}` }]
              : []),
            ...Object.entries(table(entry.env_http_headers)).flatMap(([header, variable]) =>
              typeof variable === "string" ? [{ name: header, value: `\${${variable}:-}` }] : [],
            ),
          ];
    return found("codex", name, entry, codexKeys, given);
  });
}

/** The servers the agents' own files name. The files are only read, and no value in them leaves here. */
export async function findServers(files: AgentConfigs | undefined, projects: string[]) {
  if (!files) return [];
  const read = (path: string, parse: (text: string) => FoundServer[]) =>
    readFile(path, "utf8")
      .then(parse)
      .catch((): FoundServer[] => []);
  const all = await Promise.all([
    read(files.claude, (text) => claudeServers(text, projects)),
    read(files.codex, codexServers),
  ]);
  const same = new Map<string, FoundServer>();
  const id = (server: McpServerInput) => JSON.stringify(server);
  for (const item of all.flat()) {
    const other = same.get(id(item.server));
    if (!other) same.set(id(item.server), item);
    else {
      other.agents = [...new Set([...other.agents, ...item.agents])];
      other.dropped = [...new Set([...other.dropped, ...item.dropped])];
    }
  }
  return [...same.values()];
}
