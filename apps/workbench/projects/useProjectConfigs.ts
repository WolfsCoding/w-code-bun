import { useEffect, useRef, useState } from "react";
import type { Project, ProjectAction } from "../../../packages/protocol";
import type { ProjectConfig } from "../../../packages/protocol/project";
import { call } from "../app/api";

/** The user's own actions, then the shared ones none of them replaces. */
export const allActions = (own: readonly ProjectAction[], shared: readonly ProjectAction[]) => [
  ...own,
  ...shared.filter((action) => !own.some((item) => item.name === action.name)),
];

/** What the repositories of the projects share. The selected project's is read again on focus. */
export function useProjectConfigs(projects: Project[], selected?: string) {
  const [configs, set] = useState<Record<string, ProjectConfig>>({});
  const latest = useRef(projects);
  latest.current = projects;
  const own = (id: string) => latest.current.find((project) => project.id === id)?.actions ?? [];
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
