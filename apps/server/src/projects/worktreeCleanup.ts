import { Context, Effect, Exit, Fiber, FiberSet, Layer, Result, Scope } from "effect";
import { attempt, io, refused, workspaceMethod, type WorkspaceError } from "@w-code/workspace/effects";
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import {
  resolvePreferences,
  worktreeRules,
  type Preferences,
  type StoredPreferences,
} from "@w-code/preferences";
import { Worktrees } from "@w-code/workspace/worktrees";
import type { Project, State, Thread } from "@w-code/contracts";
import {
  lossSummary,
  type CleanupReport,
  type RemovedWorktree,
  type WorktreeLoss,
  type WorktreeRemoval,
} from "@w-code/contracts/worktree";
import { formatBytes } from "@w-code/diagnostics";
import {
  WorktreeRemovalService,
  folderIdentity,
  inside,
  installedPackages,
  buildCaches,
} from "@w-code/workspace/worktreeRemoval";
import { systemClock, type TaskClock } from "../tasks/tasks";

type Row = {
  root: string;
  project: string;
  branch: string;
  head: string;
  identity: string;
  created: number;
  removed: number | null;
  aside: string | null;
};
type Deps = {
  onResult?: (report: CleanupReport) => void;
  clock?: Pick<TaskClock, "now" | "after">;
  find: (id: string) => Project | undefined;
  open: () => Project[];
  state: () => State;
  preferences: (root: string) => StoredPreferences;
  /** What runs in `folder` or below it, as a reason not to remove it. */
  busy: (folder: string) => string | undefined;
  /** Puts back the other repositories that were in a worktree. Returns those that could not. */
  restoreRepositories: (home: string, folder: string, branch: string) => Promise<string[]>;
  /** Lets go of a removed worktree. */
  release: (root: string) => void;
};
const day = 86_400_000;
const hour = 3_600_000;
// Packages can share their files with the package manager's store, and then deleting them frees little.
const WORTH_INSTALLING_AGAIN = 50 * 1024 * 1024;

export const within = (folder: string) => (path: string) => inside(folder, path);

export function enabled(rules: Preferences) {
  return (
    rules.worktreeCleanup !== "off" &&
    (rules.worktreeOnDelete ||
      rules.worktreeOnMerge ||
      rules.worktreeUnchanged ||
      rules.worktreeAfterDays > 0 ||
      rules.worktreeSettledAfterDays >= 0)
  );
}

// An unreachable remote must never make a stale local branch look integrated.
const cleanupBase = Effect.fn("WorktreeCleanup.base")(function* (root: string) {
  const { git, fetchCommit } = Worktrees.live;
  const remotes = (yield* git(root, "remote")).split(/\r?\n/).filter(Boolean);
  if (!remotes.length) {
    const branch = (yield* git(root, "symbolic-ref", "--quiet", "HEAD")).trim();
    return (yield* git(root, "rev-parse", "--verify", branch + "^{commit}")).trim();
  }
  const remote = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : undefined;
  if (remote) return yield* fetchCommit(root, remote, "HEAD");
});

const included = Effect.fn("WorktreeCleanup.included")(function* (
  root: string,
  base: string | undefined,
  head: string,
) {
  if (!base) return false;
  const range = base + ".." + head;
  const unique = (yield* Worktrees.live.git(root, "rev-list", "--count", range, "--")).trim();
  if (unique === "0") return true;
  // Git gives unrelated empty commits the same patch ID. Require ancestry for
  // any commit that disappears when the history is restricted to changed files.
  const changed = (yield* Worktrees.live.git(root, "rev-list", "--count", range, "--", ".")).trim();
  if (unique !== changed) return false;
  // Also recognize equivalent patches after a rebase or cherry-pick.
  const count = yield* Worktrees.live.git(
    root, "rev-list", "--count", "--cherry-pick", "--right-only", base + "..." + head, "--",
  );
  return count.trim() === "0";
});

/** The worktrees W Code made. Only these can be removed, by hand or by the cleanup rules. */
function prepareCleanup(
  db: Database,
  { clock = systemClock, ...deps }: Deps,
  trees: WorktreeRemovalService["Service"],
  fork: <A, E extends WorkspaceError>(work: Effect.Effect<A, E>) => Fiber.Fiber<A, E>,
) {
  db.run(`CREATE TABLE IF NOT EXISTS createdWorktrees(
    root TEXT PRIMARY KEY, project TEXT NOT NULL, branch TEXT NOT NULL, head TEXT NOT NULL,
    identity TEXT NOT NULL, created INTEGER NOT NULL, removed INTEGER, aside TEXT)`);
  const rows = db.query<Row, []>("SELECT * FROM createdWorktrees ORDER BY created");
  const find = db.query<Row, [string]>("SELECT * FROM createdWorktrees WHERE root=?");
  db.run("CREATE TABLE IF NOT EXISTS deletedThreadWorktrees(root TEXT PRIMARY KEY)");
  const pending = db.query("SELECT 1 FROM deletedThreadWorktrees WHERE root=?");
  const clear = db.query("DELETE FROM deletedThreadWorktrees WHERE root=?");
  // Projects of every frontend, as a custom one works in its folders with a host of its own.
  const listed = db.query<{ root: string }, []>(
    `SELECT coalesce(json_extract(data,'$.folder'),root) AS root
     FROM projectList LEFT JOIN projectDetails USING (frontend,root)`,
  );
  const removing = new Set<string>();
  let closed = false;
  let last: CleanupReport | undefined;

  /** The row when the folder at its path is still the one W Code made. */
  function made(root: string) {
    const row = find.get(root);
    if (!row || row.removed !== null) return;
    try {
      return folderIdentity(root) === row.identity ? row : undefined;
    } catch {
      return;
    }
  }
  function record(root: string, project: string, branch: string, head: string) {
    clear.run(root);
    db.run("INSERT OR REPLACE INTO createdWorktrees VALUES(?,?,?,?,?,?,NULL,NULL)", [
      root,
      project,
      branch,
      head,
      folderIdentity(root),
      clock.now(),
    ]);
    if (!cancel) schedule(hour);
  }
  const inUse = (root: string) =>
    deps.busy(root) ??
    (listed.all().some((item) => inside(root, item.root))
      ? "This folder is a project of its own. Remove that project first."
      : undefined);
  const inspect = Effect.fn("WorktreeCleanup.inspect")(function* (
    project: string | undefined,
    root: string,
  ) {
    const { home, texts } = yield* attempt("cleanup.verify", () => {
      const row = made(root);
      const home = row && deps.find(row.project)?.root;
      if (!row || row.project !== project || !home)
        throw Error("W Code did not create this folder, so it does not remove it.");
      const recovery = deps.state().recovery ?? {};
      const texts = Object.entries(recovery).filter(([folder]) => inside(root, folder));
      return { home, texts };
    });
    const reviewed = yield* trees.inspect(home, root, {
      files: texts.flatMap(([, files]) => Object.keys(files)),
      text: JSON.stringify(texts),
    });
    reviewed.loss.blocked ??= yield* attempt("cleanup.busy", () =>
      closed ? "W Code is closing." : inUse(root),
    );
    return reviewed;
  });

  // Prevent a second removal or new work in this checkout until cleanup settles.
  const exclusive = <A>(root: string, work: Effect.Effect<A, WorkspaceError>) =>
    Effect.acquireUseRelease(
      attempt("cleanup.lock", () => {
        if (removing.has(root)) throw Error("This worktree is being removed already.");
        removing.add(root);
      }),
      () => work,
      () =>
        Effect.sync(() => {
          removing.delete(root);
        }),
    );
  const remove = (
    project: string | undefined,
    root: string,
    request: WorktreeRemoval,
    guard?: () => string | undefined,
  ) =>
    exclusive(
      root,
      Effect.gen(function* () {
        if (!project) return yield* refused("cleanup.remove", "Unknown project");
        const reviewed = yield* inspect(project, root);
        const { branch, head } = reviewed.loss;
        return yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const warning = yield* trees.remove(reviewed, request, (aside) => {
              const reason = closed ? "W Code is closing." : (inUse(root) ?? guard?.());
              if (reason) throw Error(reason);
              try {
                db.run("UPDATE createdWorktrees SET aside=? WHERE root=?", [aside, root]);
              } catch (error) {
                // The note is only for a crash. On a full disk, removing the worktree is what makes room.
                if ((error as { code?: string }).code !== "SQLITE_FULL") throw error;
              }
            });
            yield* attempt("cleanup.record", () => {
              if (!closed) {
                clear.run(root);
                const { aside } = find.get(root)!;
                db.run("UPDATE createdWorktrees SET removed=?,branch=?,head=?,aside=? WHERE root=?", [
                  clock.now(),
                  branch,
                  head,
                  aside && existsSync(aside) ? aside : null,
                  root,
                ]);
              }
              deps.release(root);
            });
            return { removed: { root, project, branch }, warning };
          }),
        );
      }),
    );

  const free = (
    project: string,
    root: string,
    folders: { path: string }[],
    fingerprint: string,
    guard: () => string | undefined,
  ) =>
    exclusive(
      root,
      Effect.gen(function* () {
        const { loss } = yield* inspect(project, root);
        const reason = loss.blocked ?? (yield* attempt("cleanup.busy", guard));
        if (reason) return yield* refused("cleanup.free", reason);
        if (loss.fingerprint !== fingerprint)
          return yield* refused("cleanup.free", "Worktree changed during cleanup");
        yield* trees.free(
          root,
          folders.map(({ path }) => path),
        );
      }),
    );

  const threadsIn = (threads: Thread[], root: string) =>
    threads.filter((thread) => thread.worktree && inside(root, thread.worktree));
  // Only an actual deletion qualifies. A newly created checkout can also have no threads.
  function deleted(before: Thread[], after: Thread[]) {
    const remaining = new Set(after.map((thread) => thread.id));
    let queued = false;
    for (const { id, worktree, project } of before) {
      if (!worktree || remaining.has(id) || threadsIn(after, worktree).length) continue;
      const owner = deps.find(project);
      if (!owner || made(worktree)?.project !== project) continue;
      const rules = resolvePreferences(deps.preferences(owner.root));
      if (!enabled(rules) || !rules.worktreeOnDelete) continue;
      db.run("INSERT OR IGNORE INTO deletedThreadWorktrees VALUES (?)", [worktree]);
      queued = true;
    }
    return queued;
  }

  // With no inspection yet, admit possible matches for the more expensive Git checks.
  function due(
    threads: Thread[],
    state: State,
    rules: Preferences,
    row: Row,
    loss?: WorktreeLoss,
    integrated = true,
  ) {
    if (!enabled(rules)) return "Cleanup is off";
    if (threads.some((thread) => thread.id === state.current)) return "Its thread is open";
    if (threads.some((thread) => thread.pinned)) return "A pinned thread works in it";
    if (threads.some((thread) => thread.queue?.length || thread.draft.trim()))
      return "A thread has an unsent message";
    const now = clock.now();
    if (!threads.length && rules.worktreeOnDelete && pending.get(row.root)) return;
    const active = Math.max(
      row.created,
      loss?.activity ?? 0,
      ...threads.map((thread) => thread.updated),
    );
    if (rules.worktreeAfterDays > 0 && now - active >= rules.worktreeAfterDays * day) return;
    if (threads.length && threads.every((thread) => thread.settled || thread.archivedAt != null)) {
      if (rules.worktreeUnchanged && integrated) return;
      if (rules.worktreeSettledAfterDays >= 0 && threads.every((thread) => thread.settled)) {
        const settled = Math.max(...threads.map((thread) => thread.settledAt ?? thread.updated));
        if (now - settled >= rules.worktreeSettledAfterDays * day) return;
      }
    }
    const pulls = threads
      .flatMap((thread) => thread.pullRequests ?? [])
      .filter((pull) => !loss || pull.head === loss.branch);
    if (
      integrated &&
      rules.worktreeOnMerge &&
      pulls.some((pull) => pull.state === "merged") &&
      (!loss || pulls.every((pull) => pull.state === "merged"))
    )
      return;
    return "No rule applies yet";
  }
  /** Applies the selected file protections before removing folders. Branches always stay. */
  const sweep = Effect.fn("WorktreeCleanup.sweep")(function* () {
    const report: CleanupReport = { time: clock.now(), removed: [], kept: [] };
    for (const project of yield* attempt("cleanup.projects", deps.open)) {
      if (closed) break;
      if (
        !(yield* attempt("cleanup.preferences", () =>
          enabled(resolvePreferences(deps.preferences(project.root))),
        ))
      )
        continue;
      const base = yield* Effect.cached(
        cleanupBase(project.root).pipe(Effect.orElseSucceed(() => undefined)),
      );
      for (const { root, project: owner, branch } of yield* attempt("cleanup.list", () => rows.all())) {
        if (closed) break;
        const row =
          owner === project.id && !removing.has(root)
            ? yield* attempt("cleanup.made", () => made(root))
            : undefined;
        if (!row) continue;
        const decision = yield* Effect.result(
          Effect.gen(function* () {
            let reason: string | undefined;
            let state = yield* attempt("cleanup.state", deps.state);
            // Reading a whole worktree is slow, so one that no rule could pick is not read.
            const settings = () => resolvePreferences(deps.preferences(project.root));
            const rules = yield* attempt("cleanup.preferences", settings);
            const initial = threadsIn(state.threads, root);
            if (initial.length) clear.run(root);
            reason = due(initial, state, rules, row);
            if (reason) return reason;
            const reviewed = yield* inspect(project.id, root);
            const { loss } = reviewed;
            if (closed) return;
            state = yield* attempt("cleanup.state", deps.state);
            const threads = threadsIn(state.threads, root);
            const needsHistory = !!due(threads, state, rules, row, loss, false);
            const integrated =
              needsHistory &&
              !loss.blocked &&
              !!loss.branch &&
              (yield* included(project.root, yield* base, loss.head));
            const recheck = () => {
              const latest = deps.state();
              const current = settings();
              if (
                current.worktreeCleanup !== rules.worktreeCleanup ||
                worktreeRules.some((key) => current[key] !== rules[key])
              )
                return "Cleanup settings changed";
              return due(threadsIn(latest.threads, root), latest, current, row, loss, integrated);
            };
            reason = loss.blocked ?? recheck();
            if (!reason) {
              const packages = installedPackages(reviewed);
              const lost = lossSummary({
                ...loss,
                untracked: rules.worktreeKeepWhen === "tracked-changes" ? [] : loss.untracked,
                ignored:
                  rules.worktreeKeepWhen === "any-local-files"
                    ? loss.ignored.filter(({ path }) => !packages.some((item) => item.path === path))
                    : [],
              });
              if (!lost.length) {
                const { removed } = yield* remove(
                  project.id,
                  root,
                  { fingerprint: loss.fingerprint },
                  recheck,
                );
                report.removed.push(removed);
                return;
              }
              reason = "Has " + lost.join(", ");
              const active = Math.max(
                row.created,
                loss.activity,
                ...threads.map(({ updated }) => updated),
              );
              if (clock.now() - active >= day) {
                const caches =
                  rules.worktreeKeepWhen === "any-local-files"
                    ? []
                    : yield* io("cleanup.caches", () => buildCaches(reviewed));
                const folders = [...packages, ...caches];
                const bytes = folders.reduce((sum, { frees }) => sum + frees, 0);
                if (bytes >= WORTH_INSTALLING_AGAIN && !recheck()) {
                  yield* free(project.id, root, folders, loss.fingerprint, recheck);
                  reason += `. Its ${caches.length ? "rebuildable files" : "installed packages"} were deleted, ${formatBytes(bytes)}`;
                }
              }
            }
            return reason;
          }),
        );
        if (closed) break;
        const reason = Result.isFailure(decision) ? decision.failure.message : decision.success;
        if (reason) report.kept.push({ root, branch, reason });
      }
    }
    if (!closed && deps.onResult) {
      // A failure saving the summary must not change the result of the cleanup.
      try {
        deps.onResult(report);
      } catch (error) {
        console.error("Could not save the worktree cleanup report.", error);
      }
    }
    return (last = report);
  });
  let running: Fiber.Fiber<CleanupReport, WorkspaceError> | undefined;
  /** A second request shares the current sweep, including its report. */
  const run = () =>
    Effect.suspend(() => {
      if (running) return Fiber.join(running);
      const fiber = fork(sweep());
      running = fiber;
      fiber.addObserver(() => {
        if (running === fiber) running = undefined;
      });
      return Fiber.join(fiber);
    });

  const recover = Effect.fn("WorktreeCleanup.recover")(function* () {
    for (const { root, project, aside, removed } of yield* attempt("cleanup.list", () => rows.all())) {
      yield* Effect.ignore(trees.sweep(root));
      if (closed) return;
      const home = deps.find(project)?.root;
      if (!aside || !home || closed) continue;
      yield* trees
        .finish(home, root, aside)
        .pipe(
          Effect.catch((error) =>
            Effect.sync(() => console.error("Could not finish removing a worktree.", error.cause)),
          ),
        );
      if (closed) return;
      yield* attempt("cleanup.recover", () => {
        const back = removed === null && existsSync(root);
        if (back) db.run("UPDATE createdWorktrees SET aside=NULL WHERE root=?", [root]);
        else if (!existsSync(aside))
          db.run("UPDATE createdWorktrees SET aside=NULL,removed=coalesce(removed,?) WHERE root=?", [
            clock.now(),
            root,
          ]);
      });
    }
  });
  const ready = fork(
    recover().pipe(
      Effect.catch((error) =>
        Effect.sync(() => console.error("Could not read worktrees.", error.cause)),
      ),
    ),
  );
  let cancel: (() => void) | undefined;
  function schedule(ms: number) {
    cancel?.();
    cancel = clock.after(ms, () => {
      cancel = undefined;
      // An in-flight sweep may have passed a worktree whose last thread was just deleted.
      if (running) {
        running.addObserver(() => {
          if (!closed) schedule(1000);
        });
        return;
      }
      fork(
        Fiber.join(ready).pipe(
          Effect.flatMap(() => (closed ? Effect.void : Effect.asVoid(run()))),
          Effect.catch((error) =>
            Effect.sync(() => console.error("Could not clean up worktrees.", error.cause)),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              if (!closed && !cancel) schedule(hour);
            }),
          ),
        ),
      );
    });
  }
  // Until there is a worktree to look after, nothing wakes up for one.
  if (rows.all().length) schedule(60_000);

  return {
    /** Remembers a worktree W Code just made. Nothing else can be removed later. */
    record,
    deleted,
    requestSweep() {
      if (!closed && rows.all().length) schedule(1000);
    },
    made: (root: string) => !!made(root),
    /** Refuses a folder that is on its way out, so that nothing starts in it. */
    requireKept(root: string) {
      if ([...removing].some((folder) => inside(folder, root)))
        throw Error("This worktree is being removed.");
    },
    inspect: (project: string | undefined, root: string) =>
      Effect.map(inspect(project, root), (review) => review.loss),
    /** What each worktree W Code made for a project would lose. */
    losses: Effect.fn("WorktreeCleanup.losses")(function* (project: string | undefined) {
      const found: WorktreeLoss[] = [];
      for (const { root, project: owner } of yield* attempt("cleanup.list", () => rows.all())) {
        if (closed) break;
        if (owner !== project || !(yield* attempt("cleanup.made", () => made(root)))) continue;
        // One that Git no longer lists has nothing to offer here.
        const reviewed = yield* inspect(owner, root).pipe(Effect.orElseSucceed(() => undefined));
        if (reviewed) found.push(reviewed.loss);
      }
      return found;
    }),
    remove,
    restore: Effect.fn("WorktreeCleanup.restore")(function* (project: string | undefined, root: string) {
      const row = yield* attempt("cleanup.find", () => find.get(root));
      const home = row && deps.find(row.project)?.root;
      if (!row || row.project !== project || row.removed === null || !home)
        return yield* refused("cleanup.restore", "This worktree was not removed by W Code.");
      const restored = yield* trees.restore(home, root, row.branch, row.head);
      yield* attempt("cleanup.restored", () => {
        if (!closed) clear.run(root);
        if (!closed)
          db.run("UPDATE createdWorktrees SET removed=NULL,identity=?,created=? WHERE root=?", [
            folderIdentity(restored),
            clock.now(),
            root,
          ]);
      });
      const failed = yield* io("cleanup.nested", () =>
        deps.restoreRepositories(home, restored, row.branch),
      );
      if (failed.length)
        return yield* refused(
          "cleanup.restore",
          `The worktree is back, but these repositories in it are not: ${failed.join(", ")}.`,
        );
      return restored;
    }, Effect.uninterruptible),
    removed: (): RemovedWorktree[] =>
      rows
        .all()
        .filter((row) => row.removed !== null)
        .map(({ root, project, branch }) => ({ root, project, branch })),
    run,
    last: () => last,
    close() {
      if (closed) return;
      closed = true;
      cancel?.();
    },
  };
}

export const makeWorktreeCleanup = Effect.fn("WorktreeCleanup.make")(function* (
  db: Database,
  deps: Deps,
) {
  const trees = yield* WorktreeRemovalService;
  const fork = yield* FiberSet.makeRuntime<never, unknown, WorkspaceError>();
  const service = yield* attempt("cleanup.open", () => prepareCleanup(db, deps, trees, fork));
  yield* Effect.addFinalizer(() => Effect.sync(service.close));
  return service;
});

export class WorktreeCleanup extends Context.Service<
  WorktreeCleanup,
  ReturnType<typeof prepareCleanup>
>()("w-code/WorktreeCleanup") {
  static layer = (db: Database, deps: Deps) =>
    Layer.effect(WorktreeCleanup, makeWorktreeCleanup(db, deps));
}

export function worktreeCleanup(
  db: Database,
  deps: Deps,
  trees: WorktreeRemovalService["Service"] = WorktreeRemovalService.live,
) {
  const scope = Scope.makeUnsafe();
  let closing: Promise<void> | undefined;
  const service = Effect.runSync(
    makeWorktreeCleanup(db, deps).pipe(
      Effect.provideService(WorktreeRemovalService, trees),
      Scope.provide(scope),
      Effect.mapError((failure) => failure.cause),
    ),
  );
  return {
    ...service,
    close: () => (closing ??= Effect.runPromise(Scope.close(scope, Exit.void))),
    inspect: workspaceMethod(service.inspect),
    remove: workspaceMethod(service.remove),
    restore: workspaceMethod(service.restore),
    losses: workspaceMethod(service.losses),
    run: workspaceMethod(service.run),
  };
}
