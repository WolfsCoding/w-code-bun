import type { Project, WorktreeRequest } from "@w-code/contracts";
import type { ProjectAction } from "@w-code/contracts/project";
import { catalog, dropWorktree } from "@w-code/workspace/worktrees";
import { runScript } from "./scripts";

/**
 * A worktree made for a run. `release` ends the setup commands that still run in it, and `discard`
 * also takes the worktree back, for a run that never started.
 */
export type RunPlace = {
  root: string;
  release: () => void;
  discard: () => Promise<void>;
};
type Deps = {
  open: (project: Project, request: WorktreeRequest) => Promise<string>;
  prefix: (project: Project) => string;
  /** The project's own actions and the shared ones the user allowed. */
  actions: (project: Project) => ProjectAction[];
};
const SETUP_LIMIT = 30 * 60000;

/** A branch for a run of this task on this day that nothing in `taken` stands in the way of. */
export function taskBranch(prefix: string, task: string, day: string, taken: string[]) {
  const subject = task
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
  let name = (prefix && prefix.replace(/\/+$/, "") + "/") + (subject || "task") + "-" + day;
  const used = taken.map((branch) => branch.toLowerCase());
  // Git keeps branches as files, so one cannot be the folder of another.
  if (used.some((other) => name.toLowerCase().startsWith(other + "/"))) name = name.replaceAll("/", "-");
  for (let n = 1; ; n++) {
    const branch = n === 1 ? name : name + "-" + n;
    if (!used.includes(branch.toLowerCase())) return branch;
  }
}

/**
 * Makes a worktree for a run and sets it up as the workbench does for a new thread. Commands that
 * a message would wait for have to succeed first. The others run beside the agent.
 */
export async function runPlace(
  project: Project,
  { base: wanted, task, day }: { base?: string; task: string; day: string },
  signal: AbortSignal,
  deps: Deps,
): Promise<RunPlace> {
  const { trees, bases } = await catalog(project.root).catch(() => {
    throw Error("The project folder is not a Git repository, so it has no worktrees.");
  });
  const find = (name?: string) => bases.find(({ ref }) => ref === name);
  const current = trees.find((tree) => tree.current)?.branch;
  const base = wanted ? find(wanted) : (find(current) ?? find("main") ?? find("master") ?? bases.at(0));
  if (!base)
    throw Error(
      wanted ? `There is no branch ${wanted} anymore.` : "The project has no commit to start from.",
    );
  signal.throwIfAborted();
  const branch = taskBranch(
    deps.prefix(project),
    task,
    day,
    bases.map(({ ref }) => ref),
  );
  const root = await deps.open(project, { kind: "create", branch, ref: base.ref, commit: base.commit });
  const beside = new AbortController();
  async function discard() {
    beside.abort();
    // Nothing but the setup has worked in it.
    await dropWorktree(project.root, root, branch).catch(() => {});
  }
  const env = { WCODE_PROJECT_ROOT: project.root, WCODE_WORKTREE_PATH: root };
  try {
    for (const { name, command, runOnWorktreeCreate, async } of deps.actions(project)) {
      if (!runOnWorktreeCreate) continue;
      const waits = async === false;
      const options = { cwd: root, env, timeout: SETUP_LIMIT };
      const ended = runScript(command, { ...options, signal: waits ? signal : beside.signal });
      if (!waits) ended.catch(() => {});
      else if ((await ended) !== 0) throw Error(`${name} did not finish in the new worktree.`);
    }
    signal.throwIfAborted();
  } catch (error) {
    await discard();
    throw error;
  }
  return { root, release: () => beside.abort(), discard };
}
