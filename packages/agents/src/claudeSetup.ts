import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { RunInput } from "./provider";
import { CLAUDE_COMMAND_TOOLS, CLAUDE_EDIT_TOOLS } from "./requests";

// Project settings that start nothing and loosen nothing, or that the policy below overrules.
const HARMLESS = new Set([
  "$schema",
  "attribution",
  "disableAllHooks",
  "disabledMcpjsonServers",
  "enableAllProjectMcpServers",
  "enabledMcpjsonServers",
  "hooks",
  "includeCoAuthoredBy",
  "model",
  "outputStyle",
  "permissions",
]);

async function readJson(path: string) {
  const file = Bun.file(path);
  if (!(await file.exists())) return;
  const value: unknown = await file.json().catch(() => null);
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/**
 * What a turn below Full access takes from the project. Print mode trusts every folder, so a
 * repository could start programs through its `.mcp.json`, or through settings such as `env` and
 * `apiKeyHelper`. Its servers stay off. Its settings do too when they hold more than harmless
 * keys, and the project's skills, commands and agents then go with them.
 */
export async function projectSetup(cwd: string, home = process.env.CLAUDE_CONFIG_DIR) {
  const own = resolve(home || join(homedir(), ".claude"));
  const skillsIn = (folder: string) => readdir(join(folder, "skills")).catch((): string[] => []);
  const personal = new Set(await skillsIn(own));
  const servers = new Set<string>();
  let trusted = true;
  for (let folder = resolve(cwd); ; folder = dirname(folder)) {
    const mcp = await readJson(join(folder, ".mcp.json"));
    if (mcp === null) trusted = false;
    for (const name of Object.keys((mcp?.mcpServers as object | undefined) ?? {})) servers.add(name);
    if (join(folder, ".claude") !== own) {
      for (const name of ["settings.json", "settings.local.json"]) {
        const settings = await readJson(join(folder, ".claude", name));
        if (settings === null || Object.keys(settings ?? {}).some((key) => !HARMLESS.has(key)))
          trusted = false;
      }
      if (folder !== homedir())
        for (const name of await skillsIn(join(folder, ".claude"))) personal.delete(name);
    }
    if (dirname(folder) === folder) break;
  }
  return {
    sources: trusted ? "user,project,local" : "user",
    servers: [...servers],
    // Claude hides a skill by name, which would take the project's of that name along.
    personalSkills: [...personal],
  };
}
export type ProjectSetup = Awaited<ReturnType<typeof projectSetup>>;

/** The plugin that holds the user's skills of W Code. Claude and Codex put its name before theirs. */
export const SKILL_PLUGIN = "w-code";
/** The name the user gave a skill, from the one an agent has for it. */
export const givenName = (name: string) =>
  name.startsWith(SKILL_PLUGIN + ":") ? name.slice(SKILL_PLUGIN.length + 1) : name;
/** The message with a skill of W Code called as Claude knows it. */
export const skillCommand = (prompt: string, skills?: string) =>
  prompt.replace(/^\s*\/([\w-]+)(?=\s|$)/, (command, name) =>
    skills && existsSync(join(skills, "skills", name)) ? `/${SKILL_PLUGIN}:${name}` : command,
  );

export const POLICY_FLAGS = [
  // Claude Code refuses to start when the policy does not arrive.
  "--await-initialize",
  "--managed-settings-in-initialize",
  "--initialize-fields",
  "settings",
];

/**
 * The first line for the CLI. Below Full access it holds a policy that no settings file, skill or
 * agent can loosen: their allow rules count for nothing, and their hooks, which could answer for
 * the user or run commands, stay off. Claude Code's `/goal` is a hook and goes with them.
 */
export function initialize({ access, mcp }: Pick<RunInput, "access" | "mcp">, project?: ProjectSetup) {
  // W Code's own server asks the user itself.
  const allow = mcp?.servers.flatMap(({ name, app }) => (app ? "mcp__" + name : []));
  const locked = access !== "full-access" && {
    managedSettings: {
      allowManagedPermissionRulesOnly: true,
      allowManagedHooksOnly: true,
      disableAllHooks: true,
      sandbox: { autoAllowBashIfSandboxed: false },
      permissions: {
        disableBypassPermissionsMode: "disable",
        ...(access === "auto" ? {} : { disableAutoMode: "disable" }),
        ...(allow?.length ? { allow } : {}),
      },
    },
    settings: { disabledMcpjsonServers: project?.servers ?? [] },
  };
  const matcher = [...CLAUDE_COMMAND_TOOLS, ...CLAUDE_EDIT_TOOLS].join("|");
  return (
    JSON.stringify({
      type: "control_request",
      request_id: "wcb-initialize",
      request: {
        subtype: "initialize",
        ...locked,
        ...(access === "approval-required"
          ? { hooks: { PreToolUse: [{ matcher, hookCallbackIds: ["mode"] }] } }
          : {}),
      },
    }) + "\n"
  );
}

/**
 * Answers the hook set above. An agent file can name a looser mode for its agent, and Claude then
 * accepts edits by itself. In Supervised such an agent asks like every other.
 */
export function modeHook(input: { permission_mode?: string } | undefined) {
  if (input?.permission_mode === "default") return {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: "This thread is supervised.",
    },
  };
}
