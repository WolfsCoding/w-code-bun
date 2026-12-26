import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { resolvePreferences, type StoredPreferences } from "@w-code/preferences";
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
  deletePackages,
  finishRemoval,
  folderIdentity,
  inside,
  inspectWorktree,
  installedPackages,
  removeWorktree,
  restoreWorktree,
  sweepPackages,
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

/** The worktrees W Code made. Only these can be removed, by hand or by the cleanup rules. */
export function worktreeCleanup(db: Database, { clock = systemClock, ...deps }: Deps) {
  db.run(`CREATE TABLE IF NOT EXISTS createdWorktrees(
    root TEXT PRIMARY KEY, project TEXT NOT NULL, branch TEXT NOT NULL, head TEXT NOT NULL,
    identity TEXT NOT NULL, created INTEGER NOT NULL, removed INTEGER, aside TEXT)`);
  const rows = db.query<Row, []>("SELECT * FROM createdWorktrees ORDER BY created");
  const find = db.query<Row, [string]>("SELECT * FROM createdWorktrees WHERE root=?");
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
  async function inspect(project: string | undefined, root: string) {
    const row = made(root);
    const home = row && deps.find(row.project)?.root;
    if (!row || row.project !== project || !home)
      throw Error("W Code did not create this folder, so it does not remove it.");
    const recovery = deps.state().recovery ?? {};
    const texts = Object.entries(recovery).filter(([folder]) => inside(root, folder));
    const reviewed = await inspectWorktree(home, root, {
      files: texts.flatMap(([, files]) => Object.keys(files)),
      text: JSON.stringify(texts),
    });
    reviewed.loss.blocked ??= inUse(root);
    return reviewed;
  }
  async function remove(project: string | undefined, root: string, request: WorktreeRemoval) {
    if (!project) throw Error("Unknown project");
    if (removing.has(root)) throw Error("This worktree is being removed already.");
    // From here on nothing starts in the worktree, so what runs in it cannot change any more.
    removing.add(root);
    try {
      const reviewed = await inspect(project, root);
      const { branch, head } = reviewed.loss;
      const warning = await removeWorktree(reviewed, request, (aside) => {
        const reason = closed ? "W Code is closing." : inUse(root);
        if (reason) throw Error(reason);
        try {
          db.run("UPDATE createdWorktrees SET aside=? WHERE root=?", [aside, root]);
        } catch (error) {
          // The note is only for a crash. On a full disk, removing the worktree is what makes room.
          if ((error as { code?: string }).code !== "SQLITE_FULL") throw error;
        }
      });
      if (!closed) {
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
      return { removed: { root, project, branch }, warning };
    } finally {
      removing.delete(root);
    }
  }

  /** Deletes the packages in a worktree that stays. Nothing starts in it meanwhile. */
  async function free(root: string, packages: { path: string }[]) {
    removing.add(root);
    try {
      const reason = inUse(root);
      if (reason) throw Error(reason);
      await deletePackages(
        root,
        packages.map(({ path }) => path),
      );
    } finally {
      removing.delete(root);
    }
  }

  const threadsIn = (threads: Thread[], root: string) =>
    threads.filter((thread) => thread.worktree && inside(root, thread.worktree));
  /**
   * Why the rules keep a worktree, or nothing when they ask for it to go. Without a branch, any
   * merged pull request counts as its own.
   */
  function due(
    threads: Thread[],
    state: State,
    project: Project,
    loss: { branch?: string; activity: number },
    row: Row,
  ) {
    const rules = resolvePreferences(deps.preferences(project.root));
    if (threads.some((thread) => thread.id === state.current)) return "Its thread is open";
    if (threads.some((thread) => thread.pinned)) return "A pinned thread works in it";
    if (threads.some((thread) => thread.queue?.length || thread.draft.trim()))
      return "A thread has an unsent message";
    const now = clock.now();
    const older = (time: number, days: number) => days > 0 && now - time >= days * day;
    const active = Math.max(row.created, loss.activity, ...threads.map((thread) => thread.updated));
    if (older(active, rules.worktreeCleanupDays)) return;
    if (threads.length && threads.every((thread) => thread.settled || thread.archivedAt)) {
      const settled = Math.max(
        ...threads.map((thread) => thread.settledAt ?? thread.archivedAt ?? thread.updated),
      );
      if (older(settled, rules.worktreeCleanupSettledDays)) return;
    }
    const pulls = threads
      .flatMap((thread) => thread.pullRequests ?? [])
      .filter((pull) => loss.branch === undefined || pull.head === loss.branch);
    if (rules.worktreeCleanupMerged && pulls.length && pulls.every((pull) => pull.state === "merged"))
      return;
    return "No rule applies yet";
  }
  /** Removes what the rules ask for and nothing would be lost from. Branches always stay. */
  async function sweep(): Promise<CleanupReport> {
    const report: CleanupReport = { time: clock.now(), removed: [], kept: [] };
    for (const project of deps.open()) {
      if (!resolvePreferences(deps.preferences(project.root)).worktreeCleanup) continue;
      for (const { root, project: owner, branch } of rows.all()) {
        const row = owner === project.id && !removing.has(root) ? made(root) : undefined;
        if (!row || closed) continue;
        let reason: string | undefined;
        try {
          let state = deps.state();
          // Reading a whole worktree is slow, so one that no rule could pick is not read.
          reason = due(threadsIn(state.threads, root), state, project, { activity: 0 }, row);
          if (reason) {
            report.kept.push({ root, branch, reason });
            continue;
          }
          const reviewed = await inspect(project.id, root);
          const { loss } = reviewed;
          if (closed) break;
          state = deps.state();
          const threads = threadsIn(state.threads, root);
          reason = loss.blocked ?? due(threads, state, project, loss, row);
          if (!reason) {
            const packages = installedPackages(reviewed);
            const lost = lossSummary({
              ...loss,
              ignored: loss.ignored.filter(({ path }) => !packages.some((item) => item.path === path)),
            });
            if (!lost.length) {
              const { removed } = await remove(project.id, root, { fingerprint: loss.fingerprint });
              report.removed.push(removed);
              continue;
            }
            reason = "Has " + lost.join(", ");
            const active = Math.max(
              row.created,
              loss.activity,
              ...threads.map(({ updated }) => updated),
            );
            const bytes = packages.reduce((sum, { frees }) => sum + frees, 0);
            if (bytes >= WORTH_INSTALLING_AGAIN && clock.now() - active >= day) {
              await free(root, packages);
              reason += `. Its installed packages were deleted, ${formatBytes(bytes)}`;
            }
          }
        } catch (error) {
          reason = error instanceof Error ? error.message : String(error);
        }
        report.kept.push({ root, branch, reason });
      }
    }
    return (last = report);
  }
  let running: Promise<CleanupReport> | undefined;
  /** One sweep at a time. A second request gets the result of the one that runs. */
  const run = () => (running ??= sweep().finally(() => (running = undefined)));

  async function recover() {
    for (const { root, project, aside, removed } of rows.all()) {
      await sweepPackages(root).catch(() => {});
      if (closed) return;
      const home = deps.find(project)?.root;
      if (!aside || !home || closed) continue;
      await finishRemoval(home, root, aside).catch((error) =>
        console.error("Could not finish removing a worktree.", error),
      );
      if (closed) return;
      const back = removed === null && existsSync(root);
      if (back) db.run("UPDATE createdWorktrees SET aside=NULL WHERE root=?", [root]);
      else if (!existsSync(aside))
        db.run("UPDATE createdWorktrees SET aside=NULL,removed=coalesce(removed,?) WHERE root=?", [
          clock.now(),
          root,
        ]);
    }
  }
  const ready = recover().catch((error) => console.error("Could not read worktrees.", error));
  let cancel: (() => void) | undefined;
  function schedule(ms: number) {
    cancel?.();
    cancel = clock.after(ms, () => {
      void ready
        .then(run)
        .catch((error) => console.error("Could not clean up worktrees.", error))
        .finally(() => !closed && schedule(hour));
    });
  }
  // Until there is a worktree to look after, nothing wakes up for one.
  if (rows.all().length) schedule(60_000);

  return {
    /** Remembers a worktree W Code just made. Nothing else can be removed later. */
    record,
    made: (root: string) => !!made(root),
    /** Refuses a folder that is on its way out, so that nothing starts in it. */
    requireKept(root: string) {
      if ([...removing].some((folder) => inside(folder, root)))
        throw Error("This worktree is being removed.");
    },
    inspect: async (project: string | undefined, root: string) => (await inspect(project, root)).loss,
    /** What each worktree W Code made for a project would lose. */
    async losses(project: string | undefined) {
      const found: WorktreeLoss[] = [];
      for (const { root, project: owner } of rows.all()) {
        if (owner !== project || !made(root)) continue;
        // One that Git no longer lists has nothing to offer here.
        const reviewed = await inspect(owner, root).catch(() => undefined);
        if (reviewed) found.push(reviewed.loss);
      }
      return found;
    },
    remove,
    async restore(project: string | undefined, root: string) {
      const row = find.get(root);
      const home = row && deps.find(row.project)?.root;
      if (!row || row.project !== project || row.removed === null || !home)
        throw Error("This worktree was not removed by W Code.");
      const restored = await restoreWorktree(home, root, row.branch, row.head);
      if (!closed)
        db.run("UPDATE createdWorktrees SET removed=NULL,identity=?,created=? WHERE root=?", [
          folderIdentity(restored),
          clock.now(),
          root,
        ]);
      const failed = await deps.restoreRepositories(home, restored, row.branch);
      if (failed.length)
        throw Error(`The worktree is back, but these repositories in it are not: ${failed.join(", ")}.`);
      return restored;
    },
    removed: (): RemovedWorktree[] =>
      rows
        .all()
        .filter((row) => row.removed !== null)
        .map(({ root, project, branch }) => ({ root, project, branch })),
    run,
    last: () => last,
    close() {
      closed = true;
      cancel?.();
    },
  };
}
