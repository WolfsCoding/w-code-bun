import { useEffect, useMemo, useState } from "react";
import type { AgentCommand } from "@w-code/agents";
import { call } from "../app/api";
import { useWorkspace } from "../app/workspace";
import { codeLanguages } from "./codeLanguages";
import { fileSuggestions, foldersOf, suggestionsFor, type Suggestion } from "./commands";

const noFiles = { paths: [] as string[], folders: new Set<string>() };

/** Files and folders for "@". */
function useFiles(token: string, tabs: string[]) {
  const ws = useWorkspace();
  const wanted = token[0] === "@";
  const query = wanted ? token.slice(1) : "";
  const directory = query.slice(0, Math.max(0, query.lastIndexOf("/")));
  const [listed, list] = useState<{
    directory: string;
    entries: { path: string; directory: boolean }[];
  }>();
  const [project, set] = useState<typeof noFiles>();
  useEffect(() => {
    if (!wanted) return;
    let active = true;
    ws.call("list", directory)
      .catch(() => [])
      .then((entries) => active && list({ directory, entries }));
    return () => {
      active = false;
    };
  }, [ws, wanted, directory]);
  // One word asks once. The files of the last time stay until the new ones are here.
  useEffect(() => {
    if (!wanted) return;
    let active = true;
    ws.call("files")
      .then(({ paths }) => ({ paths, folders: foldersOf(paths) }))
      .catch(() => noFiles)
      .then((files) => active && set(files));
    return () => {
      active = false;
    };
  }, [ws, wanted]);
  const here = listed?.directory === directory ? listed.entries : undefined;
  const items = useMemo(
    () => (wanted ? fileSuggestions(query, tabs, here ?? [], project ?? noFiles) : []),
    [wanted, query, tabs, here, project],
  );
  return { items, loading: wanted && (!here || !project) };
}

export function useSuggestions(
  token: string,
  tabs: string[],
  agent: AgentCommand[] | undefined,
  { rich, ...options }: Parameters<typeof suggestionsFor>[3] & { rich: boolean },
): { items: Suggestion[]; loading: boolean } {
  const { skillsWithCommands } = options;
  const ws = useWorkspace();
  const files = useFiles(token, tabs);
  const [skills, set] = useState<Suggestion[]>();
  const kind = token[0];
  const wanted = kind === "$" || kind === ":" || (kind === "/" && skillsWithCommands);
  useEffect(() => {
    if (!wanted) return;
    let active = true;
    set(undefined);
    Promise.all([
      ...[".agents/skills", ".claude/skills"].map((dir) =>
        ws.call("list", dir).then(
          (entries) =>
            entries
              .filter((entry) => entry.directory)
              .map((entry): Suggestion => ({
                name: entry.name,
                path: entry.path + "/SKILL.md",
                hint: "Project",
              })),
          () => [],
        ),
      ),
      // The agent has these under a name of its own, so only their text is offered here.
      kind === ":"
        ? call("skills").then(
            (list) => list.map(({ name, description }): Suggestion => ({ name, hint: description })),
            () => [],
          )
        : [],
    ]).then((groups) => {
      const all = groups.flat();
      const first = all.filter((item, i) => all.findIndex(({ name }) => name === item.name) === i);
      if (active) set(first);
    });
    return () => {
      active = false;
    };
  }, [ws, wanted, kind]);
  if (!token || kind === "#") return { items: [], loading: false };
  if (kind === "@") return files;
  if (kind === "`") return { items: rich ? codeLanguages(token.slice(3)) : [], loading: false };
  return {
    items: suggestionsFor(token, wanted ? (skills ?? []) : [], agent ?? [], options),
    loading: (wanted && !skills) || (kind !== ":" && !agent),
  };
}
