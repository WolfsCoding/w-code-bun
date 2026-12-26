import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentConfigs } from "./agentConfigs";
import { findSkills } from "./skills";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "wcb-skills-"));
});
afterEach(() => rm(home, { recursive: true, force: true }));
const skill = (path: string, text: string) => Bun.write(join(home, path, "SKILL.md"), text);

test("finds the user's and the projects' skills with every name an agent knows them by", async () => {
  await skill(".claude/skills/review", "---\nname: review\ndescription: Reads a diff\n---\nBody");
  await skill(".codex/skills/ship", "---\r\nname: Ship it\r\n---\r\nBody");
  await skill(".codex/skills/.system/creator", "---\nname: creator\n---\n");
  await skill(".agents/skills/plain", "No header at all");
  await skill("orbit/.claude/skills/damaged", "---\nname: [\n---\n");
  await Bun.write(join(home, "orbit/.agents/skills/empty/README.md"), "Not a skill");
  const orbit = join(home, "orbit");
  expect(await findSkills(agentConfigs({}, home), [orbit])).toEqual([
    { names: ["damaged"], description: "", agent: "claude", project: orbit },
    { names: ["plain"], description: "", agent: "codex" },
    { names: ["review"], description: "Reads a diff", agent: "claude" },
    { names: ["Ship it", "ship"], description: "", agent: "codex" },
  ]);
  expect(await findSkills(undefined, [])).toEqual([]);
});

test("reads headers that Claude Code takes although they are no valid YAML", async () => {
  await skill(".claude/skills/a", "---\nname: ask\ndescription: Use when: asked\r\n---\n");
  await skill(".claude/skills/b", '---\nargument-hint: [file] [mode]\ndescription: "Reads it"\n---\n');
  expect(await findSkills(agentConfigs({}, home), [])).toEqual([
    { names: ["a"], description: "Use when: asked", agent: "claude" },
    { names: ["b"], description: "Reads it", agent: "claude" },
  ]);
});

test("follows the folders the agents were given", () => {
  expect(agentConfigs({ CLAUDE_CONFIG_DIR: "/c", CODEX_HOME: "/x" }, home)).toEqual({
    claude: { servers: join("/c", ".claude.json"), skills: [join("/c", "skills")] },
    codex: {
      servers: join("/x", "config.toml"),
      skills: [join("/x", "skills"), join(home, ".agents/skills")],
    },
  });
});
