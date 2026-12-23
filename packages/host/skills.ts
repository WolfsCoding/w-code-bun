import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Provider } from "../agents";
import type { Skill } from "../protocol";
import type { AgentConfigs } from "./agentConfigs";

const projectFolders: Record<Provider, string> = {
  codex: ".agents/skills",
  claude: ".claude/skills",
};

/** The `name` and `description` at the top of a skill file. */
function header(text: string) {
  try {
    const parsed: unknown = Bun.YAML.parse(/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "");
    const { name, description } = (parsed ?? {}) as Record<string, unknown>;
    return {
      name: typeof name === "string" ? name.trim() : "",
      description: typeof description === "string" ? description.trim().slice(0, 300) : "",
    };
  } catch {
    return { name: "", description: "" };
  }
}

async function skillsIn(folder: string, agent: Provider, project?: string): Promise<Skill[]> {
  const entries = await readdir(folder).catch(() => []);
  const found = await Promise.all(
    entries
      // Codex keeps the skills it comes with in a hidden folder.
      .filter((entry) => !entry.startsWith("."))
      .map(async (entry) => {
        const text = await readFile(join(folder, entry, "SKILL.md"), "utf8").catch(() => undefined);
        if (text === undefined) return [];
        const { name, description } = header(text);
        // Codex goes by the name in the file, and Claude by the folder.
        const names = [...new Set([name || entry, entry])];
        return [{ names, description, agent, ...(project === undefined ? {} : { project }) }];
      }),
  );
  return found.flat();
}

/** The skills in the user's own folders, and those in each of these projects. */
export async function findSkills(configs: AgentConfigs | undefined, projects: string[]) {
  const agents = ["codex", "claude"] as const;
  const lists = await Promise.all([
    ...agents.flatMap((agent) =>
      (configs?.[agent].skills ?? []).map((folder) => skillsIn(folder, agent)),
    ),
    ...projects.flatMap((project) =>
      agents.map((agent) => skillsIn(join(project, projectFolders[agent]), agent, project)),
    ),
  ]);
  return lists.flat().sort((a, b) => a.names[0].localeCompare(b.names[0]));
}
