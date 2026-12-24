import { useEffect, useState } from "react";
import { GitBranch, RotateCcw } from "lucide-react";
import type { WorktreeCatalog } from "../../../packages/protocol";
import {
  lossSummary,
  type RemovedWorktree,
  type WorktreeLoss,
} from "../../../packages/protocol/worktree";
import { call, callIn } from "../app/api";

export type RemovalHost = {
  /** The project's own folder. The worktree itself may be the open one. */
  project: string;
  /** Saves unsaved editor text first, so the host lists it. */
  flush: () => Promise<void>;
  removed: (worktree: RemovedWorktree) => void;
};
const label = (loss: WorktreeLoss) => loss.branch || "Detached HEAD";
const size = (bytes: number) =>
  bytes < 1024
    ? bytes + " B"
    : bytes < 1024 ** 2
      ? (bytes / 1024).toFixed(1) + " KB"
      : bytes < 1024 ** 3
        ? (bytes / 1024 ** 2).toFixed(1) + " MB"
        : (bytes / 1024 ** 3).toFixed(1) + " GB";
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function Lost({ title, lines }: { title: string; lines: string[] }) {
  return (
    !!lines.length && (
      <section className="wt-lost" aria-label={title}>
        <strong>{title}</strong>
        <pre tabIndex={0}>{lines.join("\n")}</pre>
      </section>
    )
  );
}

/** Lists what removing one worktree deletes and asks for it. */
export function RemoveWorktree({
  host: { project, flush, removed },
  busy,
  setBusy,
  path,
  done,
}: {
  host: RemovalHost;
  busy: string;
  setBusy: (label: string) => void;
  path: string;
  /** `warning` says what could not be cleaned up. */
  done: (warning?: string) => void;
}) {
  const [loss, setLoss] = useState<WorktreeLoss>();
  const [error, setError] = useState("");
  const [deleteBranch, setDeleteBranch] = useState(false);
  async function review() {
    setBusy("Checking what would be lost…");
    try {
      await flush();
      setLoss(await callIn(project, "worktreeLoss", path));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy("");
    }
  }
  useEffect(() => void review(), [path]);
  async function remove() {
    if (!loss || busy) return;
    setBusy("Removing worktree…");
    setError("");
    try {
      await flush();
      const { fingerprint } = loss;
      const result = await callIn(project, "removeWorktree", path, { fingerprint, deleteBranch });
      removed(result.removed);
      done(result.warning);
    } catch (e) {
      const reason = message(e);
      await review();
      setError(reason);
    }
  }
  const lost = loss && lossSummary(loss, deleteBranch);
  const commits = loss?.commits.map((commit) => commit.hash.slice(0, 8) + "  " + commit.subject) ?? [];
  const more = (loss?.commitCount ?? 0) - commits.length;
  if (more > 0) commits.push(`and ${more} more`);
  return (
    <form
      className="wt-removal"
      onSubmit={(event) => {
        event.preventDefault();
        void remove();
      }}
    >
      <p className="wt-path">{path}</p>
      {loss?.blocked ? (
        <p role="alert">{loss.blocked}</p>
      ) : (
        loss && (
          <>
            <p className="wt-verdict">
              {lost?.length
                ? "This deletes the following for good. It cannot be undone."
                : "Nothing is lost. Every file is in a commit" +
                  (loss.branch ? `, and the branch ${loss.branch} stays.` : ".")}
            </p>
            <div className="wt-losses">
              <Lost
                title={`Uncommitted changes (${loss.changes.length})`}
                lines={loss.changes.map((change) => change.status.padEnd(3) + change.path)}
              />
              <Lost title={`Untracked files (${loss.untracked.length})`} lines={loss.untracked} />
              <Lost title={`Unsaved editor text (${loss.unsaved.length})`} lines={loss.unsaved} />
              <Lost
                title={`Repositories inside (${loss.repositories.length})`}
                lines={loss.repositories.map(({ path, note }) => path + (note && "  " + note))}
              />
              <Lost
                title={`Ignored files (${loss.ignored.length})`}
                lines={loss.ignored.map(({ path, files, bytes }) =>
                  path.endsWith("/")
                    ? `${path}  ${files.toLocaleString()} files, ${size(bytes)}`
                    : `${path}  ${size(bytes)}`,
                )}
              />
              {(deleteBranch || !loss.branch) && (
                <Lost title={`Commits only here (${loss.commitCount})`} lines={commits} />
              )}
            </div>
            {loss.branch && (
              <label className="wt-check">
                <input
                  type="checkbox"
                  checked={deleteBranch}
                  disabled={!!busy}
                  onChange={(event) => setDeleteBranch(event.target.checked)}
                />
                <span>
                  Also delete the branch <code>{loss.branch}</code>
                  {loss.commitCount > 0 &&
                    (loss.commitCount === 1
                      ? " and its commit that is nowhere else"
                      : ` and its ${loss.commitCount} commits that are nowhere else`)}
                </span>
              </label>
            )}
          </>
        )
      )}
      {error && <p role="alert">{error}</p>}
      <div className="row wt-actions">
        <button type="button" autoFocus disabled={!!busy} onClick={() => done()}>
          Cancel
        </button>
        <button type="submit" className="wt-danger" disabled={!!busy || !loss || !!loss.blocked}>
          {lost?.length ? "Delete and Remove" : "Remove Worktree"}
        </button>
      </div>
    </form>
  );
}

/** Every worktree W Code made for the project. Several go at once when nothing is lost. */
export function CleanUpWorktrees({
  host: { project, flush, removed },
  busy,
  setBusy,
  review,
  done,
}: {
  host: RemovalHost;
  busy: string;
  setBusy: (label: string) => void;
  review: (path: string) => void;
  done: (warning?: string) => void;
}) {
  const [losses, setLosses] = useState<WorktreeLoss[]>();
  const [chosen, choose] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState("");
  useEffect(() => {
    setBusy("Checking worktrees…");
    flush()
      .then(() => callIn(project, "worktreeLosses"))
      .then(setLosses, (e) => setError(message(e)))
      .finally(() => setBusy(""));
  }, []);
  const safe = losses?.filter((loss) => !loss.blocked && !lossSummary(loss).length) ?? [];
  async function remove() {
    const failed: string[] = [];
    for (const loss of safe.filter(({ path }) => chosen.has(path))) {
      setBusy(`Removing ${label(loss)}…`);
      try {
        const { fingerprint } = loss;
        const result = await callIn(project, "removeWorktree", loss.path, { fingerprint });
        removed(result.removed);
        if (result.warning) failed.push(result.warning);
      } catch (e) {
        failed.push(label(loss) + ": " + message(e));
      }
    }
    done(failed.join("\n") || undefined);
  }
  return (
    <form
      className="wt-removal"
      onSubmit={(event) => {
        event.preventDefault();
        void remove();
      }}
    >
      <p className="wt-verdict">
        Worktrees W Code made for this project. Their branches stay. Tick the ones with nothing to lose,
        or review the others one by one.
      </p>
      {safe.length > 1 && (
        <label className="wt-check">
          <input
            type="checkbox"
            checked={chosen.size === safe.length}
            disabled={!!busy}
            onChange={(event) =>
              choose(new Set(event.target.checked ? safe.map(({ path }) => path) : []))
            }
          />
          <span>Select all with nothing to lose</span>
        </label>
      )}
      <ul className="scroll wt-cleanup">
        {losses?.map((loss) => {
          const { path, blocked } = loss;
          const lost = lossSummary(loss);
          return (
            <li key={path} data-tip={path}>
              <label className="wt-check">
                <input
                  type="checkbox"
                  aria-label={"Remove " + label(loss)}
                  checked={chosen.has(path)}
                  disabled={!!busy || !safe.includes(loss)}
                  onChange={(event) => {
                    const next = new Set(chosen);
                    if (event.target.checked) next.add(path);
                    else next.delete(path);
                    choose(next);
                  }}
                />
                <GitBranch />
                <span className="clip">{label(loss)}</span>
                <small className="fill">
                  {blocked ?? (lost.length ? "Would lose " + lost.join(", ") : "Nothing to lose")}
                </small>
              </label>
              {!blocked && !!lost.length && (
                <button type="button" disabled={!!busy} onClick={() => review(path)}>
                  Review…
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {losses && !losses.length && <p>W Code has made no worktrees for this project.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="row wt-actions">
        <button type="button" disabled={!!busy} onClick={() => done()}>
          Back
        </button>
        <button type="submit" className="wt-danger" disabled={!!busy || !chosen.size}>
          {chosen.size > 1 ? `Remove ${chosen.size} Worktrees` : "Remove Worktree"}
        </button>
      </div>
    </form>
  );
}

/** Whether the thread's worktree was removed, asked again for each thread that is opened. */
export function useRemovedWorktree(root: string | undefined, thread: string) {
  const [gone, setGone] = useState<RemovedWorktree>();
  const [checked, check] = useState(0);
  useEffect(() => {
    setGone(undefined);
    if (!root) return;
    let active = true;
    call("removedWorktrees")
      .then((all) => active && setGone(all.find((item) => item.root === root)))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [root, thread, checked]);
  return [gone, () => check((n) => n + 1)] as const;
}

export function RestoreWorktree({
  worktree: { root, project, branch },
  restored,
}: {
  worktree: RemovedWorktree;
  restored: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function restore() {
    setBusy(true);
    setError("");
    try {
      await callIn(project, "restoreWorktree", root);
      restored();
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }
  return (
    <div className="row wt-removed" role="status">
      <span className="fill">
        {error ||
          `The worktree of this thread was removed. ${branch ? "Its branch is " + branch + "." : ""}`}
      </span>
      <button disabled={busy} onClick={restore}>
        <RotateCcw />
        {busy ? "Restoring…" : "Restore worktree"}
      </button>
    </div>
  );
}

export const removable = (catalog?: WorktreeCatalog) =>
  !!catalog?.trees.some((tree) => tree.created && !tree.unavailable);
