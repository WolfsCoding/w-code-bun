import { useEffect, useState } from "react";
import { useWorkspace } from "../workspace";

const commands = [
  ["model", "Switch response model"],
  ["attach", "Attach files, folders or secrets"],
  ["actions", "Browse thread actions"],
  ["permissions", "Choose permissions"],
  ["fork", "Fork thread with context"],
];
export type Suggestion = {
  name: string;
  path?: string;
  hint?: string;
  directory?: boolean;
  /** The heading it is listed under. */
  group?: string;
  /** The link that goes into the text for something other than a file. */
  mention?: string;
};

/** Skills carry a path, which tells them apart from commands in the / list. */
export function useSuggestions(token: string, tabs: string[], skillsWithCommands: boolean) {
  const ws = useWorkspace();
  const [items, set] = useState<Suggestion[]>([]);
  const kind = token[0];
  const query = token.slice(1).toLowerCase();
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
  const list: Suggestion[] =
    kind === "/" ? [...commands.map(([name, hint]) => ({ name, hint })), ...items] : items;
  return list.filter((item) => item.name.toLowerCase().includes(query)).slice(0, 40);
}
