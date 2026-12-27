import type { AcpExtras } from "./acp";
import type { Env } from "./process";

/** The agent W Code Bun adds to OpenCode's own for Supervised. */
export const SUPERVISED = "w-code-supervised";
/**
 * OpenCode puts the rules of an agent after all others and follows the last one that matches, so
 * nothing in the user's or a project's configuration loosens these. A subagent would have the rules
 * of its own agent instead. The names are those of version 1, which version 2 still reads.
 */
const supervised = {
  description: "Asks before it changes, runs or fetches something",
  mode: "primary",
  permission: {
    "*": "ask",
    ...Object.fromEntries(
      ["glob", "grep", "list", "lsp", "todowrite", "todoread", "skill", "question"].map((name) => [
        name,
        "allow",
      ]),
    ),
    read: { "*": "allow", "*.env": "ask", "*.env.*": "ask", "*.env.example": "allow" },
    // Runs scripts whose calls are asked about one by one.
    execute: "allow",
    bash: "ask",
    edit: "ask",
    webfetch: "ask",
    websearch: "ask",
    external_directory: "ask",
    task: "deny",
    // They hand the session to another agent.
    plan_enter: "deny",
    plan_exit: "deny",
  },
};

/** Adds the agent to the configuration that OpenCode takes from its environment. */
export function openCodeEnv({ OPENCODE_CONFIG_CONTENT: own }: Env, disableBackground = false): Env {
  let config;
  try {
    config = own?.trim() ? (Bun.JSONC.parse(own) as { agent?: object; compaction?: object }) : {};
  } catch {
    throw Error("OPENCODE_CONFIG_CONTENT is not valid JSON. Correct it under Settings → Providers.");
  }
  if (disableBackground) config.compaction = { ...config.compaction, background: false };
  const agent = { ...config.agent, [SUPERVISED]: supervised };
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, agent }) };
}

/** OpenCode 2 tells about its child sessions in a notification of its own. */
export const openCodeExtras: AcpExtras = {
  capabilities: { "opencode/child-session-updates": true },
  update(method, params) {
    if (!/^_?opencode\/session\/child_update$/.test(method)) return;
    const { childSessionId, parentSessionId, title, type, update, status, error } = params;
    if (typeof childSessionId !== "string") return;
    if (type === "update") return { session: childSessionId, update: update as object };
    const ended = { completed: "end_turn", interrupted: "cancelled" }[status as string];
    const running = status === "created" || status === "running";
    return {
      session: typeof parentSessionId === "string" ? parentSessionId : undefined,
      update: {
        sessionUpdate: "subagent_update",
        sessionId: childSessionId,
        ...(typeof title === "string" && { title }),
        state: running ? { state: "running" } : { state: "idle", stopReason: ended ?? "failed", error },
      },
    };
  },
};
