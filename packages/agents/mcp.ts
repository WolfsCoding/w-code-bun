import { readdirSync, rmSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { valuesOf, type McpReport, type ReadyServer } from "../mcp";
import type { AgentEvent, AgentRequest, RunInput } from "./index";

export type ServersForTurn = {
  servers: ReadyServer[];
  /** Told what the CLI says about each server, without any secret in it. */
  report: (reports: McpReport[]) => void;
  /** Sees every line of the CLI first. True for one that is not part of the conversation. */
  watch?: (frame: object, redact: (text: string) => string) => boolean;
  /** Other values to keep out of the conversation. The user can add one while the turn runs. */
  secrets?: () => string[];
  /** Skills the user hid, by any name either agent knows them by. */
  disabledSkills?: string[];
};
type Ask = NonNullable<RunInput["ask"]>;
type Env = Record<string, string | undefined>;
type Target = Pick<RunInput, "provider" | "access">;

// TOML escapes keep every other character away from cmd.exe, which starts an npm-installed Codex.
const toml = (text: string) =>
  `"${text.replace(/[^A-Za-z0-9_.\/:@-]/gu, (char) => {
    const code = char.codePointAt(0)!.toString(16);
    return code.length > 4 ? "\\U" + code.padStart(8, "0") : "\\u" + code.padStart(4, "0");
  })}"`;
const table = (entries: [string, string][]) =>
  `{${entries.map(([key, value]) => `${toml(key)}=${toml(value)}`).join(",")}}`;
const list = (items: string[]) => `[${items.map(toml).join(",")}]`;

/**
 * Codex takes servers as config overrides. Secrets go through its environment, because a command
 * line can be read by other programs, and are kept out of the shell the agent uses.
 */
function codexServers({ servers }: ServersForTurn, access: RunInput["access"], inherited: Env) {
  const settings: string[] = [];
  const env: Record<string, string> = {};
  const hidden = new Set<string>();
  const refused: McpReport[] = [];
  const find = (from: Env, name: string) =>
    Object.entries(from).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  // A stdio server gets a secret only under the name it has in Codex's own environment.
  function conflict(name: string, value: string) {
    if (/^(codex|openai)_/i.test(name)) return "Codex reads that name itself";
    if ((find(env, name) ?? value) !== value) return "another server has a different value for it";
    if ((find(inherited, name) ?? value) !== value)
      return "the environment already has a different value for it";
  }
  for (const { name, transport, app } of servers) {
    const values = valuesOf(transport);
    const plain = values
      .filter((value) => !value.sensitive)
      .map(({ name, value }): [string, string] => [name, value]);
    const secret = values.filter((value) => value.sensitive);
    const key = `mcp_servers.${name}.`;
    if (transport.type === "stdio") {
      const clash = secret
        .map((value) => ({ name: value.name, reason: conflict(value.name, value.value) }))
        .find((value) => value.reason);
      if (clash) {
        refused.push({
          name,
          state: "failed",
          error: `Codex cannot take ${clash.name} as a secret: ${clash.reason}. Claude can still use this server.`,
        });
        continue;
      }
      for (const value of secret) {
        // The agent's shell keeps what it would have without the server.
        if (find(inherited, value.name) === undefined) hidden.add(value.name);
        env[value.name] = value.value;
      }
      settings.push(key + "command=" + toml(transport.command), key + "args=" + list(transport.args));
      if (plain.length) settings.push(key + "env=" + table(plain));
      if (secret.length) settings.push(key + "env_vars=" + list(secret.map((value) => value.name)));
    } else {
      settings.push(key + "url=" + toml(transport.url));
      if (plain.length) settings.push(key + "http_headers=" + table(plain));
      const sources = secret.map((value): [string, string] => {
        const source = "WCB_MCP_" + hidden.size;
        hidden.add(source);
        env[source] = value.value;
        return [value.name, source];
      });
      if (sources.length) settings.push(key + "env_http_headers=" + table(sources));
    }
    // `codex exec` has nobody to ask. `prompt` makes it refuse a tool while approval_policy is
    // `never`, also one that calls itself read-only, and sends it to the reviewer in Auto.
    settings.push(
      key +
        "default_tools_approval_mode=" +
        toml(app || access === "full-access" ? "approve" : "prompt"),
    );
    // Its tools wait for the user or for another agent. Codex gives up on a call after a minute.
    if (app) settings.push(key + "tool_timeout_sec=86400");
  }
  if (settings.length) {
    // Codex starts afresh for every turn and by default leaves out servers that need over a second.
    settings.push("mcp_optional_startup_grace_ms=10000");
    if (hidden.size) settings.push("shell_environment_policy.exclude=" + list([...hidden]));
    // Codex reports a server that fails in its log only.
    env.RUST_LOG = "error,codex_mcp=warn,codex_mcp_startup=warn";
  }
  return { settings, env, refused };
}

export const claudeConfig = ({ servers }: ServersForTurn) =>
  JSON.stringify({
    mcpServers: Object.fromEntries(
      servers.map(({ name, transport }) => {
        const values = Object.fromEntries(valuesOf(transport).map((value) => [value.name, value.value]));
        return [
          name,
          transport.type === "stdio"
            ? { type: "stdio", command: transport.command, args: transport.args, env: values }
            : { type: "http", url: transport.url, headers: values },
        ];
      }),
    ),
  });

/** Hides skills from the model, whatever the user's or the project's own settings say. */
function withoutSkills(provider: RunInput["provider"], names: string[] = []) {
  if (!names.length) return [];
  if (provider === "codex")
    return [
      "-c",
      `skills.config=[${names.map((name) => `{name=${toml(name)},enabled=false}`).join(",")}]`,
    ];
  // The same names in JSON, which escapes UTF-16 units. They stay away from cmd.exe here too.
  const json = (name: string) =>
    `"${name.replace(/[^\w.:-]/g, (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"))}"`;
  return ["--settings", `{"skillOverrides":{${names.map((name) => json(name) + ':"off"').join(",")}}}`];
}

/** `args` with the servers added, and what the CLI needs in its environment for them. */
export function withServers(
  args: string[],
  { provider, access }: Target,
  mcp: ServersForTurn,
  /** Where `claudeConfig` was written. */
  config: string,
  inherited: Env = process.env,
) {
  const next = [...args];
  const skills = withoutSkills(provider, mcp.disabledSkills);
  if (provider === "codex") {
    const { settings, env, refused } = codexServers(mcp, access, inherited);
    const added = [...settings.flatMap((setting) => ["-c", setting]), ...skills];
    next.splice(next.indexOf("--json") + 1, 0, ...added);
    return { args: next, env, refused };
  }
  next.splice(next.indexOf("--strict-mcp-config") + 1, 0, "--mcp-config", config, ...skills);
  // Claude asks about every other mode's MCP tools, or lets its classifier decide in Auto.
  next[next.indexOf("--allowedTools") + 1] += mcp.servers
    .filter((server) => server.app || access === "full-access")
    .map((server) => `,mcp__${server.name}`)
    .join("");
  return { args: next, env: {}, refused: [] as McpReport[] };
}

/** The server and tool a Claude tool name such as mcp__notes__search stands for. */
export function serverTool(tool: string, mcp: ServersForTurn | undefined) {
  for (const { name } of mcp?.servers ?? []) {
    const prefix = `mcp__${name}__`;
    if (tool.startsWith(prefix)) return { server: name, tool: tool.slice(prefix.length) };
  }
}

/** The secrets to look for. Short ones are left out, as they would match ordinary words. */
const secretsOf = ({ servers, secrets }: ServersForTurn) =>
  servers
    .flatMap((server) => valuesOf(server.transport))
    .filter((value) => value.sensitive)
    // A server can repeat a token without the scheme in front of it.
    .flatMap(({ value }) => [value, value.split(" ").at(-1)!])
    .concat(secrets?.() ?? [])
    .filter((value) => value.length >= 8)
    .flatMap((value) => [value, JSON.stringify(value).slice(1, -1)])
    .sort((a, b) => b.length - a.length);

export function redactor(mcp: ServersForTurn) {
  return (text: string) =>
    secretsOf(mcp).reduce((clean, secret) => clean.replaceAll(secret, "••••"), text);
}

/** Passes events on without secrets. Call `end` after the last one. */
export function redactEvents(mcp: ServersForTurn, emit: (event: AgentEvent) => void) {
  const redact = redactor(mcp);
  // Claude sends text in pieces, so what may be the start of a secret waits for the next piece.
  let held: Extract<AgentEvent, { type: "text" }> | undefined;
  const end = () => {
    if (held) emit(held);
    held = undefined;
  };
  const send = (event: AgentEvent) => {
    if (event.type !== "text" || event.startsMessage) end();
    if (event.type !== "text") return emit(JSON.parse(redact(JSON.stringify(event))));
    const next = { ...event, ...held, value: redact((held?.value ?? "") + event.value) };
    held = undefined;
    const { value } = next;
    const secrets = secretsOf(mcp);
    let cut = Math.max(0, value.length - (secrets[0]?.length ?? 0));
    while (cut < value.length && !secrets.some((secret) => secret.startsWith(value.slice(cut)))) cut++;
    if (cut === value.length) return emit(next);
    if (cut === 0) return void (held = next);
    emit({ ...next, value: value.slice(0, cut) });
    held = { type: "text", value: value.slice(cut), ...(next.commentary && { commentary: true }) };
  };
  return { send, end };
}

/** Asks the user without secrets. Answers go back under the questions Claude put. */
export function redactAsk(mcp: ServersForTurn, ask: Ask): Ask {
  const redact = redactor(mcp);
  return async (request) => {
    const shown: AgentRequest = { ...JSON.parse(redact(JSON.stringify(request))), id: request.id };
    const { answers, ...reply } = await ask(shown);
    if (!answers || !request.questions || !shown.questions) return reply;
    const keys = shown.questions.map((item) => item.question);
    return {
      ...reply,
      answers: Object.fromEntries(request.questions.map((item, i) => [item.question, answers[keys[i]]])),
    };
  };
}

/** What Codex logged about servers that did not start. It says nothing about the others. */
export function codexReports(log: string, { servers }: ServersForTurn): McpReport[] {
  const failed = new Map<string, string>();
  for (const [, name, error] of log.matchAll(
    /MCP server (?:startup failed|unavailable) server_name="([^"]*)" (?:error|reason)=(.*)/g,
  ))
    if (!failed.has(name))
      failed.set(
        name,
        error
          .trim()
          .replace(/^"(.*)"$/, "$1")
          .slice(0, 500),
      );
  return servers.map(({ name }) => {
    const error = failed.get(name);
    return error === undefined ? { name, state: "unreported" } : { name, state: "failed", error };
  });
}

type ClaudeServer = { name?: string; status?: string; error?: string; tools?: { name?: string }[] };
type ClaudeFrame = {
  type?: string;
  subtype?: string;
  tools?: string[];
  mcp_servers?: ClaudeServer[];
  mcp_server_errors?: { name?: string; message?: string }[];
  response?: { request_id?: string; response?: { mcpServers?: ClaudeServer[] } };
};
function claudeReport({ name = "", status, error, tools = [] }: ClaudeServer): McpReport {
  if (status === "connected")
    return { name, state: "connected", tools: tools.flatMap((tool) => tool.name ?? []) };
  if (status === "needs-auth")
    return {
      name,
      state: "failed",
      error:
        "The server wants a sign-in. Sign in under Settings → MCP servers, or add a header with a token.",
    };
  if (status === "failed")
    return { name, state: "failed", error: error?.slice(0, 500) || "The server did not start." };
  return { name, state: "unreported" };
}
const STATUS_REQUEST = "wcb-mcp-status";

/** A folder only this user can open. The system's temporary folder can be shared. */
async function privateFolder() {
  const dir = await mkdtemp(join(tmpdir(), `wcb-mcp-${process.pid}-`));
  if (process.platform === "win32") {
    // Drops what the folder inherits and lets in its owner (S-1-3-4) alone.
    const { exitCode } = Bun.spawnSync(
      ["icacls.exe", dir, "/inheritance:r", "/grant:r", "*S-1-3-4:(OI)(CI)F"],
      { stdout: "ignore", stderr: "ignore" },
    );
    if (exitCode !== 0) {
      await rm(dir, { recursive: true, force: true });
      throw Error("Could not protect the folder for the MCP server settings.");
    }
  }
  return dir;
}

/**
 * Deletes the folders of processes that ended before they could, in `root`. A folder is named
 * after the process that made it and is kept while that process runs.
 */
export function sweepServerFolders(root = tmpdir()) {
  const running = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ESRCH";
    }
  };
  for (const name of readdirSync(root)) {
    const pid = Number(/^wcb-mcp-(\d+)-/.exec(name)?.[1]);
    if (pid && !running(pid)) removeNow(join(root, name));
  }
}
function removeNow(dir: string) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Still open somewhere. The turn's own delete or the next start gets it.
  }
}

/** Gives a turn's servers to the CLI and passes on what it says about them. */
export async function prepareServers(
  input: Target & Pick<RunInput, "signal">,
  args: string[],
  { servers, report, watch, secrets, disabledSkills }: ServersForTurn,
) {
  const redact = redactor({ servers, report, secrets });
  const tell = (reports: McpReport[]) =>
    report(
      reports.map((item) => (item.state === "failed" ? { ...item, error: redact(item.error) } : item)),
    );
  const mcp = { servers, report: tell, disabledSkills };
  const dir = input.provider === "claude" ? await privateFolder() : undefined;
  // An app that is closing stops its turns and may not live to see an awaited delete through.
  const drop = () => {
    if (dir) removeNow(dir);
  };
  input.signal.addEventListener("abort", drop, { once: true });
  const clean = async () => {
    input.signal.removeEventListener("abort", drop);
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  };
  try {
    input.signal.throwIfAborted();
    const config = dir ? join(dir, "servers.json") : "";
    if (dir) await writeFile(config, claudeConfig(mcp), { mode: 0o600 });
    const { refused, ...handed } = withServers(args, input, mcp, config);
    tell(refused);
    const given = {
      ...mcp,
      servers: servers.filter(({ name }) => !refused.some((item) => item.name === name)),
    };
    return {
      ...handed,
      clean,
      redact,
      log: (text: string) => tell(codexReports(text, given)),
      /** Reads Claude's frames about servers. True for one that has no other meaning. */
      frame(raw: object, ask?: (line: string) => void) {
        if (watch?.(raw, redact)) return true;
        const frame = raw as ClaudeFrame;
        if (frame.type === "control_response" && frame.response?.request_id === STATUS_REQUEST) {
          tell((frame.response.response?.mcpServers ?? []).map(claudeReport));
          return true;
        }
        if (frame.type !== "system" || frame.subtype !== "init") return false;
        // Every server has started or failed by now, and no tool has run yet.
        void clean().catch(() => {});
        tell([
          ...(frame.mcp_servers ?? []).map((server) =>
            claudeReport({
              ...server,
              tools: frame.tools?.flatMap((tool) => {
                const found = serverTool(tool, mcp);
                return found?.server === server.name ? { name: found?.tool } : [];
              }),
            }),
          ),
          ...(frame.mcp_server_errors ?? []).map((item) =>
            claudeReport({ name: item.name, status: "failed", error: item.message }),
          ),
        ]);
        // The first event does not say why a server failed.
        ask?.(
          JSON.stringify({
            type: "control_request",
            request_id: STATUS_REQUEST,
            request: { subtype: "mcp_status" },
          }) + "\n",
        );
        return false;
      },
    };
  } catch (error) {
    drop();
    throw error;
  }
}
