import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { branchPrefixOf, type Preferences } from "@w-code/preferences";
import type { Thread } from "@w-code/contracts";
import { callIn } from "../app/api";
import { branchFor } from "../threads/severalModels";
import {
  baseOf,
  freeBranch,
  moveTo,
  pickedBase,
  pickedRepositories,
  startsFromRemote,
  startsInWorktree,
  takenBranches,
} from "./start";

type Shell = {
  threads: Thread[];
  rootOf: (thread: Thread) => string | undefined;
  preferencesOf: (project: string) => Preferences;
  patch: (change: Partial<Thread>, id: string) => void;
  /** Runs what the project sets up in a new worktree. */
  setUp: (thread: Thread, root: string) => void;
  /** Sends the message in the box of this thread, or queues it until the setup is done. */
  deliver: (thread: Thread) => void;
  report: (error: unknown) => void;
};

/** Makes the worktree of a new thread when its first message is sent. */
export function useWorktreeStarts(shell: Shell) {
  const latest = useRef(shell);
  latest.current = shell;
  const [preparing, setPreparing] = useState<string[]>([]);
  const threadOf = (id: string) => latest.current.threads.find((thread) => thread.id === id);

  async function create(thread: Thread, root: string) {
    const start = await callIn(root, "worktreeStart");
    if (!start) return;
    const { ref, commit } = baseOf(start, pickedBase(thread));
    const fromRemote = startsFromRemote(thread, latest.current.preferencesOf(thread.project));
    // Made while the branch gets its name, unless it was while the message was written.
    await callIn(root, "prepareWorktree", ref, fromRemote).catch(() => {});
    const taken = takenBranches(start);
    const { id, provider, account, draft } = thread;
    const named = await callIn(root, "generateBranchName", {
      ...{ thread: id, provider, account, message: draft },
    }).catch(() => undefined);
    const branch = named
      ? freeBranch(named, taken)
      : branchFor(branchPrefixOf(latest.current.preferencesOf(thread.project)), draft, "", taken);
    // The thread can be gone by now.
    if (!threadOf(id)) return;
    const repositories = pickedRepositories(thread, start);
    const request = { kind: "create", branch, ref, commit, fromRemote, repositories } as const;
    return (await callIn(root, "openWorktree", request)).root;
  }
  async function begin(thread: Thread, root: string) {
    const { id } = thread;
    setPreparing((old) => [...old, id]);
    try {
      const worktree = await create(thread, root);
      const current = threadOf(id);
      if (!current) return;
      if (worktree) {
        flushSync(() => latest.current.patch({ ...moveTo(current, worktree), start: undefined }, id));
        latest.current.setUp(threadOf(id)!, worktree);
      }
      latest.current.deliver(threadOf(id)!);
    } catch (error) {
      latest.current.report(error);
    } finally {
      setPreparing((old) => old.filter((item) => item !== id));
    }
  }

  return {
    preparing: (id: string) => preparing.includes(id),
    /** False when the thread works where it is, and its message can be sent. */
    begin(thread: Thread) {
      const root = shell.rootOf(thread);
      if (!root || !startsInWorktree(thread, shell.preferencesOf(thread.project))) return false;
      if (!preparing.includes(thread.id)) void begin(thread, root);
      return true;
    },
  };
}
