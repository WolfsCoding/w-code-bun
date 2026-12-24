import { delimiter, join } from "node:path";
import { fakeProgram } from "../../packages/agents/fixtures/program";

/** Puts stand-ins for the CLIs in front, so a check never asks the user's own for their sign-in. */
export async function standInAgents(profile: string) {
  const tools = join(profile, "agents");
  await fakeProgram(tools, "claude", "claude", "account");
  await fakeProgram(tools, "codex", "codex", "account");
  Object.assign(process.env, {
    PATH: tools + delimiter + process.env.PATH,
    CLAUDE_CONFIG_DIR: join(profile, "claude-home"),
    CODEX_HOME: join(profile, "codex-home"),
  });
}
