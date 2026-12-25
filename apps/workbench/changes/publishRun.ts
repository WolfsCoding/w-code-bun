// Follows the order and rules of runStackedAction in T3 Code's apps/server/src/git/GitManager.ts.
import { useSyncExternalStore } from "react";
import type { CommitOptions, Repo, Thread } from "../../../packages/protocol";
import type { PullLink } from "../../../packages/pulls/model";
import type { Workspace } from "../app/workspace";
import { featureBranch, heldBack, type Plan } from "./next";

const titles = {
  message: "Write the message",
  branch: "Create a branch",
  commit: "Commit",
  push: "Push",
  pull: "Open a pull request",
};
type StepId = keyof typeof titles;
export type Step = { id: StepId; state: "waiting" | "running" | "done" | "failed"; text: string };
export type Run = {
  steps: Step[];
  active: boolean;
  /** Set while the running step can be stopped. */
  cancel?: () => void;
  problem?: string;
  notes: string[];
};
export type Work = {
  thread: Pick<Thread, "id" | "provider" | "account">;
  /** What was on screen when the button was pressed. */
  branch: string;
  checkout: NonNullable<Repo["checkout"]>;
  /** Empty to have it written. */
  message: string;
  options: CommitOptions;
  newBranch: boolean;
  dirty: (path: string) => boolean;
  refresh: () => Promise<unknown>;
  /** Keeps a written message for the next try. */
  keep: (branch: string, message: string) => void;
  committed: (branch: string) => void;
  link: (pull: PullLink) => void;
};

/** How long a finished run stays on screen, as in T3 Code. */
const SHOWN = 10_000;
// By checkout and outside React, so a run goes on and stays visible while other threads are open.
const runs = new Map<string, Run>();
const listeners = new Set<() => void>();
function show(root: string, run?: Run) {
  if (run) runs.set(root, run);
  else runs.delete(root);
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const useRun = (root: string) => useSyncExternalStore(subscribe, () => runs.get(root));
export function dismissRun(root: string) {
  if (!runs.get(root)?.active) show(root);
}

/** Runs the steps of a plan one by one. The first one that fails ends it, and nothing is undone. */
export async function publish(
  { root, call }: Pick<Workspace, "root" | "call">,
  plan: Plan,
  work: Work,
): Promise<Run | undefined> {
  if (runs.get(root)?.active) return;
  const { thread, options } = work;
  const ids: StepId[] = [
    ...(plan.commit && !work.message.trim() ? (["message"] as const) : []),
    ...(plan.commit && work.newBranch ? (["branch"] as const) : []),
    ...(plan.commit ? (["commit"] as const) : []),
    ...(plan.push ? (["push"] as const) : []),
    ...(plan.pull ? (["pull"] as const) : []),
  ];
  let run: Run = {
    steps: ids.map((id) => ({ id, state: "waiting", text: titles[id] })),
    active: true,
    notes: [],
  };
  let stopped = false;
  const update = (patch: Partial<Run>) => show(root, (run = { ...run, ...patch }));
  const mark = (id: StepId | undefined, patch: Partial<Step>) =>
    update({ steps: run.steps.map((step) => (step.id === id ? { ...step, ...patch } : step)) });
  /** Lets the user stop `task`. Without `cancel` a step cannot be stopped halfway. */
  async function stoppable<T>(task: Promise<T>, cancel: () => Promise<unknown>) {
    update({
      cancel() {
        stopped = true;
        update({ cancel: undefined });
        void cancel().catch(() => {});
      },
    });
    try {
      return await task;
    } finally {
      update({ cancel: undefined });
    }
  }
  /** `task` returns what the step says once it is done. */
  async function step(id: StepId, text: string, task: () => Promise<string>) {
    if (!ids.includes(id)) return;
    if (stopped) throw Error("Stopped");
    mark(id, { state: "running", text });
    mark(id, { text: await task(), state: "done" });
  }

  let branch = work.branch;
  let message = work.message.trim();
  async function read() {
    const { branch: current, checkout } = await call("git");
    if (!checkout) throw Error("This folder is not a Git repository.");
    if (current !== branch) throw Error(`${branch} is no longer checked out.`);
    if (checkout.readOnly) throw Error(checkout.readOnly);
    return checkout;
  }
  /** The files to commit must be the ones that were on screen, and that the message describes. */
  async function unchanged() {
    const now = await read();
    const { checkout: before } = work;
    if (before.staged.length ? now.index !== before.index : now.revision !== before.revision)
      throw Error(
        work.message.trim()
          ? "Git status changed. Review the files and try again."
          : "The files changed while the message was written. Review both and commit again.",
      );
  }
  async function stageAll() {
    const checkout = await read();
    if (checkout.staged.length) return checkout;
    const held = heldBack(checkout);
    const paths = checkout.unstaged
      .filter((file) => !file.unavailable && !held.includes(file.path))
      .map((file) => file.path);
    if (!paths.length)
      throw Error(
        held.length
          ? "The names of the new files suggest secrets. Check the ones to commit."
          : "There is nothing to commit.",
      );
    if (paths.some(work.dirty)) throw Error("Save your unsaved files first.");
    await call("gitAction", { kind: "stage", paths, revision: checkout.revision });
    if (held.length)
      update({
        notes: ["Not committed, because the name suggests secrets: " + held.join(", "), ...run.notes],
      });
    return read();
  }

  update({});
  try {
    await step("message", "Writing the message…", async () => {
      if (!work.checkout.staged.length && work.checkout.unstaged.some((file) => work.dirty(file.path)))
        throw Error("Save your unsaved files first.");
      const written = await stoppable(
        call("generateCommitMessage", thread.id, thread.provider, thread.account),
        () => call("cancelCommitMessage", thread.id),
      );
      message = written.message;
      work.keep(branch, message);
      const held = work.checkout.staged.length ? [] : heldBack(work.checkout);
      const unsent = written.skipped.filter((path) => !held.includes(path));
      if (unsent.length)
        update({ notes: ["Not sent, because the name suggests secrets: " + unsent.join(", ")] });
      return "Wrote the message";
    });
    if (plan.commit) await unchanged();
    await step("branch", "Creating a branch…", async () => {
      const { local, remote } = await call("branches");
      const taken = [
        ...local.map((item) => item.name),
        ...remote.map((name) => name.slice(name.indexOf("/") + 1)),
      ];
      const name = featureBranch(message.split("\n", 1)[0], taken);
      await call("branchAction", { kind: "create", name });
      branch = name;
      work.keep(branch, message);
      return "Created " + name;
    });
    await step("commit", "Committing…", async () => {
      const { revision } = await stageAll();
      await call("gitAction", { kind: "commit", revision, message, options });
      work.committed(work.branch);
      work.committed(branch);
      void work.refresh();
      return `Committed “${message.split("\n", 1)[0]}”`;
    });
    await step("push", "Pushing…", async () => {
      const { head } = await read();
      await stoppable(call("push", head), () => call("cancelPush"));
      return "Pushed " + branch;
    });
    await step("pull", "Preparing the pull request…", async () => {
      const { existing, base, head, commits, ...found } = await call("pullDraft");
      if (existing) {
        work.link(existing);
        return `#${existing.number} is open for this branch`;
      }
      if (found.branch !== branch) throw Error(`${branch} is no longer checked out.`);
      if (branch === base) throw Error(`Pull requests go into ${base}. Switch to another branch first.`);
      if (!commits) throw Error(`There are no commits that ${base} does not have.`);
      mark("pull", { text: "Writing the pull request…" });
      const { title, body, skipped } = await stoppable(
        call("generatePullText", thread.id, thread.provider, base, thread.account),
        () => call("cancelPullText", thread.id),
      );
      if (skipped.length)
        update({
          notes: [...run.notes, "Not sent, because the name suggests secrets: " + skipped.join(", ")],
        });
      if (stopped) throw Error("Stopped");
      mark("pull", { text: "Opening the pull request…" });
      const pull = await call("createPull", { head, branch, base, title, body, draft: false });
      work.link(pull);
      return `Opened #${pull.number} ${pull.title}`;
    });
  } catch (error) {
    const at = run.steps.find((step) => step.state !== "done")?.id;
    mark(at, { state: "failed", text: at && titles[at] });
    update({
      problem: stopped ? "Stopped." : error instanceof Error ? error.message : String(error),
    });
  }
  await work.refresh();
  update({ active: false, cancel: undefined });
  if (!run.problem && !run.notes.length)
    setTimeout(() => {
      if (runs.get(root) === run) show(root);
    }, SHOWN);
  return run;
}
