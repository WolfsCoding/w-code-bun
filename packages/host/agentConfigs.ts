import { homedir } from "node:os";
import { join } from "node:path";
import type { Provider } from "../agents";

/** Where an agent keeps the user's own MCP servers and skills. They are only read. */
export type AgentConfigs = Record<Provider, { servers: string; skills: string[] }>;
export function agentConfigs(env = process.env, home = homedir()): AgentConfigs {
  const codex = env.CODEX_HOME || join(home, ".codex");
  return {
    claude: {
      // Without the variable Claude keeps this file beside its folder, not in it.
      servers: join(env.CLAUDE_CONFIG_DIR || home, ".claude.json"),
      skills: [join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "skills")],
    },
    codex: {
      servers: join(codex, "config.toml"),
      skills: [join(codex, "skills"), join(home, ".agents", "skills")],
    },
  };
}
