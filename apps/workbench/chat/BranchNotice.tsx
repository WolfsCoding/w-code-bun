import { useState } from "react";
import { GitBranch } from "lucide-react";
import type { Thread } from "../../../packages/protocol";
import { useWorkspace } from "../app/workspace";
import { Banner } from "./Banner";

/** Dismissed until the app starts again, for one change of one thread. */
const dismissed = new Set<string>();

/**
 * Says that the project's folder left the branch the thread last ran on. A worktree has a branch of
 * its own. `branch` is the one checked out now.
 */
export function BranchNotice({
  thread,
  branch,
  unsaved,
  restored,
}: {
  thread: Thread;
  branch: string;
  unsaved?: (path: string) => boolean;
  /** Called with the files the checkout removed. */
  restored?: (removed: string[]) => void;
}) {
  const ws = useWorkspace();
  const [restoring, restore] = useState(false);
  const [problem, explain] = useState("");
  const [, hide] = useState(0);
  const { id, branch: last, worktree, draft } = thread;
  const key = JSON.stringify([id, last, branch]);
  if (!last || !branch || last === branch || worktree || !draft.trim() || dismissed.has(key))
    return null;
  async function checkOut() {
    const open = thread.tabs.find((path) => unsaved?.(path));
    if (open) return explain(`Save or discard unsaved changes in ${open} first.`);
    restore(true);
    explain("");
    try {
      restored?.(await ws.call("branchAction", { kind: "checkout", ref: "refs/heads/" + last }));
    } catch (error) {
      explain(error instanceof Error ? error.message : String(error));
    }
    restore(false);
  }
  return (
    <Banner
      tone={problem ? "error" : "warning"}
      className="chat-branch"
      icon={<GitBranch />}
      title={`Branch changed from ${last}`}
      detail={problem || `Sending will continue on ${branch === "(detached)" ? "a commit" : branch}.`}
      dismissLabel="Dismiss branch change notice"
      dismiss={() => {
        dismissed.add(key);
        hide((count) => count + 1);
      }}
    >
      <button disabled={restoring} onClick={() => void checkOut()}>
        {restoring ? "Restoring…" : "Restore branch"}
      </button>
    </Banner>
  );
}
