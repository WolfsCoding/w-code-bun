import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { Context, Effect, Exit, Fiber, FiberSet, Layer, Scope } from "effect";
import { Worktrees, type WorktreeOptions } from "@w-code/workspace/worktrees";
import { runWorkspace } from "@w-code/workspace/effects";
import { systemClock, type TaskClock } from "../tasks/tasks";
import { persist, syncResult } from "../threads/persistence";

type Base = { ref: string; commit: string };
type Prepared = { folder: string; commit: string };
type Early = {
  key: string;
  made: Fiber.Fiber<Prepared | undefined>;
  cancel: () => void;
};
const KEEP = 5 * 60_000;
const keyOf = ({ ref, commit }: Base, options: WorktreeOptions) =>
  JSON.stringify([
    ref,
    commit,
    options.worktreeFolder,
    options.worktreeFromRemote,
    options.worktreeSubmodules,
    options.sparsePatterns,
  ]);

/** Each project has one expiring preparation. Only a successful claim transfers ownership. */
export const makeWorktreesAhead = Effect.fn("WorktreesAhead.make")(function* (
  db: Database,
  clock: Pick<TaskClock, "after"> = systemClock,
) {
  const trees = yield* Worktrees;
  const early = new Map<string, Early>();
  let closed = false;
  const start = yield* FiberSet.makeRuntime<never, Prepared | undefined, never>();
  const cleanup = yield* FiberSet.make<void, never>();
  const schedule = yield* FiberSet.runtime(cleanup)<never>();
  const left = yield* persist("ahead.load", () => {
    db.run("CREATE TABLE IF NOT EXISTS aheadWorktrees(root TEXT PRIMARY KEY, home TEXT NOT NULL)");
    return db.query<{ root: string; home: string }, []>("SELECT * FROM aheadWorktrees").all();
  });
  const forget = (folder: string) =>
    persist("ahead.forget", () => {
      if (!closed) db.run("DELETE FROM aheadWorktrees WHERE root=?", [folder]);
    });
  // Leave the durable intent for the next start if Git cannot drop this folder now.
  const drop = (home: string, folder: string) =>
    trees.dropAhead(home, folder).pipe(Effect.andThen(forget(folder)), Effect.ignore);

  const make = Effect.fn("WorktreesAhead.makeOne")(function* (
    home: string,
    base: Base,
    options: WorktreeOptions,
  ) {
    let folder = "";
    return yield* trees
      .makeAhead(home, base, options, (planned) => {
        if (closed) throw Error("W Code is closing.");
        db.run("INSERT INTO aheadWorktrees VALUES(?,?)", [planned, home]);
        folder = planned;
      })
      .pipe(
        Effect.onError(() => (folder ? drop(home, folder) : Effect.void)),
        Effect.orElseSucceed(() => undefined),
      );
  });

  function discard(home: string) {
    const old = early.get(home);
    if (!old) return;
    early.delete(home);
    old.cancel();
    schedule(
      Fiber.join(old.made).pipe(
        Effect.flatMap((made) => (made ? drop(home, made.folder) : Effect.void)),
      ),
    );
  }
  const expire = (home: string) => clock.after(KEEP, () => discard(home));
  for (const { root, home } of left) if (existsSync(home)) schedule(drop(home, root));

  const close = Effect.sync(() => {
    closed = true;
    for (const { cancel } of early.values()) cancel();
    early.clear();
  });
  yield* Effect.addFinalizer(() => close);

  const prepare = Effect.fn("WorktreesAhead.prepare")(function* (
    home: string,
    ref: string,
    options: WorktreeOptions,
  ) {
    const base = { ref, commit: yield* trees.branchCommit(home, ref) };
    if (closed) return;
    const key = keyOf(base, options);
    const current = early.get(home);
    if (current?.key === key) {
      current.cancel();
      current.cancel = expire(home);
      return;
    }
    discard(home);
    early.set(home, { key, made: start(make(home, base, options)), cancel: expire(home) });
  });

  const take = Effect.fn("WorktreesAhead.take")(function* (
    home: string,
    base: Base,
    options: WorktreeOptions,
    branch: string,
    commit: string,
  ) {
    const found = early.get(home);
    if (found?.key !== keyOf(base, options)) return;
    early.delete(home);
    found.cancel();
    const made = yield* Fiber.join(found.made);
    if (!made) return;
    if (made.commit === commit && !closed) {
      const claimed = yield* Effect.isSuccess(trees.claimAhead(home, made.folder, branch, commit));
      if (claimed) {
        // After unlock it belongs to the thread even if deleting the intent fails.
        yield* Effect.ignore(forget(made.folder));
        return made.folder;
      }
    }
    schedule(drop(home, made.folder));
  }, Effect.uninterruptible);
  return { prepare, take, cleaned: FiberSet.awaitEmpty(cleanup), close };
});

export class WorktreesAhead extends Context.Service<
  WorktreesAhead,
  Effect.Success<ReturnType<typeof makeWorktreesAhead>>
>()("w-code/WorktreesAhead") {
  static layer = (db: Database, clock?: Pick<TaskClock, "after">) =>
    Layer.effect(WorktreesAhead, makeWorktreesAhead(db, clock));
}

export function worktreesAhead(
  db: Database,
  clock?: Pick<TaskClock, "after">,
  trees: Worktrees["Service"] = Worktrees.live,
) {
  const scope = Scope.makeUnsafe();
  let closing: Promise<void> | undefined;
  const ahead = syncResult(
    makeWorktreesAhead(db, clock).pipe(Effect.provideService(Worktrees, trees), Scope.provide(scope)),
  );
  return {
    prepare: (...args: Parameters<typeof ahead.prepare>) => runWorkspace(ahead.prepare(...args)),
    take: (...args: Parameters<typeof ahead.take>) => runWorkspace(ahead.take(...args)),
    cleaned: () => Effect.runPromise(ahead.cleaned),
    close: () => (closing ??= Effect.runPromise(Scope.close(scope, Exit.void))),
  };
}
