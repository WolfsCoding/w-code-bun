import { useEffect, useState } from "react";
import type { AgentCommand } from "../../../packages/agents";
import { useWorkspace } from "../app/workspace";
import { suggestionsFor, type Suggestion } from "./commands";

export function useSuggestions(
  token: string,
  tabs: string[],
  agent: AgentCommand[],
  options: Parameters<typeof suggestionsFor>[3] & { disabledSkills: string[] },
) {
  const { skillsWithCommands, disabledSkills } = options;
  const ws = useWorkspace();
  const [items, set] = useState<Suggestion[]>([]);
  const kind = token[0];
  const directory = token.slice(1, token.lastIndexOf("/") + 1).replace(/\/$/, "");
  useEffect(() => {
    let active = true;
    set([]);
    if (kind === "@") {
      ws.call("list", directory)
        .then((files) => {
          const paths = new Map<string, Suggestion>(
            tabs.map((path) => [path, { name: path, path, hint: "Open" }]),
          );
          for (const entry of files)
            if (!paths.has(entry.path))
              paths.set(entry.path, { ...entry, name: entry.path + (entry.directory ? "/" : "") });
          if (active) set([...paths.values()]);
        })
        .catch(() => {});
    }
    if (kind === "$" || (kind === "/" && skillsWithCommands)) {
      Promise.all(
        [".agents/skills", ".claude/skills"].map((dir) => ws.call("list", dir).catch(() => [])),
      ).then((groups) => {
        if (active)
          set(
            groups
              .flat()
              .filter((entry) => entry.directory)
              .map((entry) => ({ name: entry.name, path: entry.path + "/SKILL.md", hint: "Project" })),
          );
      });
    }
    return () => {
      active = false;
    };
  }, [kind, directory, tabs, skillsWithCommands]);
  if (!token) return [];
  const usable = (name: string) => !disabledSkills.includes(name);
  return suggestionsFor(
    token,
    kind === "@" ? items : items.filter(({ name }) => usable(name)),
    agent.filter(({ name, skill }) => !skill || usable(name)),
    options,
  );
}
