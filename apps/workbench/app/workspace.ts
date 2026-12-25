import { createContext, useContext } from "react";
import type {
  Project,
  ProjectIcon,
  ProjectPatch,
  Thread,
  ThreadGroup,
  WorkspaceMethods,
} from "../../../packages/protocol";
import type { ProjectGroup } from "../projects/order";
import { callIn } from "./api";

/** Where a thread works: its project's folder, or a worktree of that project. */
export type Workspace = {
  root: string;
  /** The project's name. */
  name: string;
  project: string;
  /** The icon picked for the project. */
  icon?: ProjectIcon;
  /** Calls the host in this workspace. */
  call: <M extends keyof WorkspaceMethods>(
    name: M,
    ...args: Parameters<WorkspaceMethods[M]>
  ) => Promise<ReturnType<WorkspaceMethods[M]>>;
};

/** What the shell offers for managing projects. Menus and popups build on this. */
export type ProjectActions = {
  list: Project[];
  /** The same projects, those of one repository together when the user wants that. */
  groups: ProjectGroup[];
  archived: Project[];
  /** Projects whose threads the sidebar lists. Undefined lists every project. */
  scope?: string[];
  setScope: (ids?: string[]) => void;
  /** Sets the scope, and leaves the selected thread when its project is not in it. */
  choose: (ids: string[]) => void;
  /** The project of threads started without one. It is only on the list once it has threads. */
  scratch?: string;
  /** Narrows the scope to a project and opens its latest open thread, or a new one. */
  open: (id: string) => void;
  /** Opens the dialog that adds a folder, a clone or a new project. */
  add: () => void;
  /** Takes a project off the list. Its files and its saved threads stay. */
  remove: (id: string) => void;
  /** Hides a project with its threads. Rejects while one of them runs. */
  archive: (id: string) => Promise<void>;
  restore: (id: string) => Promise<void>;
  /** Asks where the project's folder is now. */
  changeFolder: (project: Project) => void;
  update: (id: string, patch: ProjectPatch) => void;
  /** Opens Settings at the project's panel. */
  settings: (id: string) => void;
  /** Starts a thread in `project`, or in the selected thread's project. It joins `group`. */
  newThread: (project?: string, group?: ThreadGroup) => void;
};

// One object per root, so effects that depend on a workspace run only when the root changes.
const known = new Map<string, Workspace>();
export function workspaceOf(thread: Thread, projects: Project[]): Workspace | undefined {
  const project = projects.find((item) => item.id === thread.project);
  return project && workspaceIn(project, thread.worktree);
}
export function workspaceIn(project: Project, root = project.root): Workspace {
  const key = JSON.stringify([root, project.id, project.name, project.icon]);
  let workspace = known.get(key);
  if (!workspace) {
    workspace = {
      root,
      name: project.name,
      project: project.id,
      icon: project.icon,
      call: (name, ...args) => callIn(root, name, ...args),
    };
    known.set(key, workspace);
  }
  return workspace;
}

export const WorkspaceContext = createContext<Workspace | null>(null);
/** The workspace of the thread this part of the workbench shows. */
export function useWorkspace() {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw Error("No thread is selected");
  return workspace;
}
