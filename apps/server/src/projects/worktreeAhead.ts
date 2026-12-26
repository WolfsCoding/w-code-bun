// Follows createWorktreeAhead in T3 Code's GitVcsDriverCore.
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import {
  branchCommit,
  claimAhead,
  dropAhead,
  makeAhead,
  type WorktreeOptions,
} from "@w-code/workspace/worktrees";
import { systemClock, type TaskClock } from "../tasks/tasks";

type Base = { ref: string; commit: string };
type Early = {
  key: string;
  made: Promise<{ folder: string; commit: string } | undefined>;
  cancel: () => void;
};
const KEEP = 5 * 60_000;

/** Worktrees made while a message is written, so that its thread starts as soon as it is sent. */
export function worktreesAhead(db: Database, clock: Pick<TaskClock, "after"> = systemClock) {
  db.run("CREATE TABLE IF NOT EXISTS aheadWorktrees(root TEXT PRIMARY KEY, home TEXT NOT NULL)");
  /** One for each project, by its folder. */
  const early = new Map<string, Early>();
  let closed = false;

  const forget = (folder: string) =>
    void (closed || db.run("DELETE FROM aheadWorktrees WHERE root=?", [folder]));
  let cleaned = Promise.resolve();
  /** What cannot be deleted now is deleted at the next start. */
  function drop(home: string, folder: string) {
    const dropped = dropAhead(home, folder).then(
      () => forget(folder),
      () => {},
    );
    cleaned = Promise.all([cleaned, dropped]).then(() => {});
  }
  const keyOf = ({ ref, commit }: Base, options: WorktreeOptions) =>
    JSON.stringify([
      ...[ref, commit, options.worktreeFolder, options.worktreeFromRemote],
      ...[options.worktreeSubmodules, options.sparsePatterns],
    ]);

  async function make(home: string, base: Base, options: WorktreeOptions) {
    let folder = "";
    try {
      return await makeAhead(home, base, options, (planned) => {
        if (closed) throw Error("W Code is closing.");
        db.run("INSERT INTO aheadWorktrees VALUES(?,?)", [planned, home]);
        folder = planned;
      });
    } catch {
      // Sending makes the worktree then, and says what is wrong.
      if (folder) drop(home, folder);
    }
  }
  function discard(home: string) {
    const old = early.get(home);
    if (!old) return;
    early.delete(home);
    old.cancel();
    const gone = old.made.then((made) => made && drop(home, made.folder));
    cleaned = Promise.all([cleaned, gone]).then(() => {});
  }
  const expire = (home: string) => clock.after(KEEP, () => discard(home));

  // Left by a host that closed before their messages were sent.
  const left = db.query<{ root: string; home: string }, []>("SELECT * FROM aheadWorktrees").all();
  for (const { root, home } of left) if (existsSync(home)) drop(home, root);

  return {
    /** Makes a worktree from a branch, or keeps the one there is for longer. */
    async prepare(home: string, ref: string, options: WorktreeOptions) {
      const base = { ref, commit: await branchCommit(home, ref) };
      if (closed) return;
      const key = keyOf(base, options);
      const current = early.get(home);
      if (current?.key === key) {
        current.cancel();
        current.cancel = expire(home);
        return;
      }
      discard(home);
      early.set(home, { key, made: make(home, base, options), cancel: expire(home) });
    },
    /** Hands out the worktree made for this base with `branch` in it, if it starts at `commit`. */
    async take(home: string, base: Base, options: WorktreeOptions, branch: string, commit: string) {
      const found = early.get(home);
      if (found?.key !== keyOf(base, options)) return;
      early.delete(home);
      found.cancel();
      const made = await found.made;
      if (!made) return;
      if (made.commit === commit)
        try {
          await claimAhead(home, made.folder, branch, commit);
          forget(made.folder);
          return made.folder;
        } catch {
          // An ordinary one is made instead.
        }
      drop(home, made.folder);
    },
    /** Resolves when every worktree that is not needed any more is deleted. */
    async cleaned() {
      for (let seen; seen !== cleaned;) await (seen = cleaned);
    },
    close() {
      closed = true;
      for (const { cancel } of early.values()) cancel();
    },
  };
}
