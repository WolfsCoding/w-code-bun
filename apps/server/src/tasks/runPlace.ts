import { Effect, Exit, Scope } from "effect";
import { taskError, taskIO } from "./runtime";
import type { Project, WorktreeRequest } from "@w-code/contracts";
import type { ProjectAction } from "@w-code/contracts/project";
import { Worktrees } from "@w-code/workspace/worktrees";
import { script } from "./scripts";

/**
 * A worktree made for a run. `release` ends the setup commands that still run in it, and `discard`
 * also takes the worktree back, for a run that never started.
 */
export type RunPlace = {
  root: string;
  release: () => void | Promise<void>;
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
export const preparePlace = Effect.fn("tasks.preparePlace")(function* (
  project: Project,
  {
    base: wanted,
    fromRemote,
    task,
    day,
  }: { base?: string; fromRemote?: boolean; task: string; day: string },
  signal: AbortSignal,
  deps: Deps,
) {
  const worktrees = yield* Worktrees;
  const { trees, bases } = yield* worktrees
    .catalog(project.root)
    .pipe(
      Effect.mapError(() =>
        taskError("catalog", "The project folder is not a Git repository, so it has no worktrees."),
      ),
    );
  const find = (name?: string) => bases.find(({ ref }) => ref === name);
  const current = trees.find((tree) => tree.current)?.branch;
  const base = wanted ? find(wanted) : (find(current) ?? find("main") ?? find("master") ?? bases.at(0));
  if (!base)
    return yield* Effect.fail(
      taskError(
        "base",
        wanted ? `There is no branch ${wanted} anymore.` : "The project has no commit to start from.",
      ),
    );
  if (signal.aborted) return yield* Effect.fail(taskError("setup", signal.reason));
  const branch = taskBranch(
    deps.prefix(project),
    task,
    day,
    bases.map(({ ref }) => ref),
  );
  // Creation cannot be abandoned mid-write. Acquire ownership before accepting interruption.
  const acquire = Effect.gen(function* () {
    const root = yield* taskIO("worktree", () =>
      deps.open(project, {
        kind: "create",
        branch,
        ref: base.ref,
        commit: base.commit,
        ...(fromRemote !== undefined && { fromRemote }),
      }),
    );
    const beside = yield* Scope.make();
    const release = Scope.close(beside, Exit.void);
    // Only setup has worked in it. Wait for those commands before removing the worktree.
    const discard = release.pipe(
      Effect.andThen(worktrees.dropWorktree(project.root, root, branch)),
      Effect.ignore,
    );
    return { root, beside, release, discard };
  });
  return yield* Effect.acquireUseRelease(
    acquire,
    ({ root, beside, release, discard }) =>
      Effect.gen(function* () {
        const env = { WCODE_PROJECT_ROOT: project.root, WCODE_WORKTREE_PATH: root };
        for (const { name, command, runOnWorktreeCreate, async } of deps.actions(project)) {
          if (!runOnWorktreeCreate) continue;
          const run = script(command, { cwd: root, env, timeout: SETUP_LIMIT, signal });
          if (async !== false)
            yield* Effect.forkIn(Effect.ignore(run), beside, { startImmediately: true });
          else if ((yield* run) !== 0)
            return yield* Effect.fail(taskError("setup", `${name} did not finish in the new worktree.`));
        }
        if (signal.aborted) return yield* Effect.fail(taskError("setup", signal.reason));
        return {
          root,
          release: () => Effect.runPromise(release),
          discard: () => Effect.runPromise(discard),
        };
      }),
    ({ discard }, exit) => (Exit.isFailure(exit) ? discard : Effect.void),
  );
});

export const runPlace = (...args: Parameters<typeof preparePlace>): Promise<RunPlace> =>
  Effect.runPromise(Effect.provide(preparePlace(...args), Worktrees.layer));
