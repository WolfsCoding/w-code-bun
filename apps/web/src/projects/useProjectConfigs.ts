import { useEffect, useRef, useState } from "react";
import type { Project, ProjectAction } from "@w-code/contracts";
import type { ProjectConfig } from "@w-code/contracts/project";
import { call } from "../app/api";

/** What the repository of one project shares, read again when the window gets the focus. */
export function useProjectConfig(id: string | undefined) {
  const [read, set] = useState<{ id: string; config: ProjectConfig }>();
  const latest = useRef(id);
  latest.current = id;
  async function load() {
    if (id === undefined) return;
    // The files of an archived project cannot be read.
    const config = await call("projectConfig", id).catch(() => undefined);
    if (latest.current === id) set(config && { id, config });
  }
  useEffect(() => {
    void load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [id]);
  return { config: read?.id === id ? read?.config : undefined, load };
}

/** The user's actions, then the shared ones none of them replaces. */
export const allActions = (own: readonly ProjectAction[], shared: readonly ProjectAction[]) => [
  ...own,
  ...shared.filter((action) => !own.some((item) => item.name === action.name)),
];

/** What the repositories of the projects share. The selected project's is read again on focus. */
export function useProjectConfigs(projects: Project[], defaults: ProjectAction[], selected?: string) {
  const [configs, set] = useState<Record<string, ProjectConfig>>({});
  const latest = useRef({ projects, defaults });
  latest.current = { projects, defaults };
  const own = (id: string) =>
    latest.current.projects.find((project) => project.id === id)?.actions ?? latest.current.defaults;
  /** Reads `w.json` again and returns every action of the project. */
  async function load(id: string) {
    // A project that was just removed or archived shares nothing.
    const config = await call("projectConfig", id).catch(() => undefined);
    if (config) set((old) => ({ ...old, [id]: config }));
    return allActions(own(id), config?.actions ?? []);
  }
  useEffect(() => {
    if (selected === undefined) return;
    const read = () => void load(selected);
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [selected]);
  return { load, actionsOf: (id: string) => allActions(own(id), configs[id]?.actions ?? []) };
}
