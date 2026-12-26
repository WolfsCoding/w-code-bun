// Follows the order and rules of runStackedAction in T3 Code's apps/server/src/git/GitManager.ts.
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { callInEffect, type HostTransport } from "../app/transport";
import { useSyncExternalStore } from "react";
import type { CommitOptions, Repo, Thread, WorkspaceMethods } from "@w-code/contracts";
import type { PullLink } from "@w-code/pulls/model";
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
// A lost cancellation acknowledgment must not hold the checkout indefinitely.
const CANCEL_WAIT = 2_000;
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
export const currentRun = (root: string) => runs.get(root);
export const useRun = (root: string) => useSyncExternalStore(subscribe, () => currentRun(root));
export function dismissRun(root: string) {
  if (!runs.get(root)?.active) show(root);
}

class PublishError extends Error {
  readonly _tag = "PublishError";
}
const fail = (message: string) => Effect.fail(new PublishError(message));
const failed = (error: unknown) => (error instanceof Error ? error : new PublishError(String(error)));
type GitCall<R> = <M extends keyof WorkspaceMethods>(
  name: M,
  ...args: Parameters<WorkspaceMethods[M]>
) => Effect.Effect<ReturnType<WorkspaceMethods[M]>, Error, R>;

/** Promise adapter for embedded workspaces that supply their own caller. */
export function publish(
  { root, call }: Pick<Workspace, "root" | "call">,
  plan: Plan,
  work: Work,
): Promise<Run | undefined> {
  const request: GitCall<never> = (name, ...args) =>
    Effect.tryPromise({ try: () => call(name, ...args), catch: failed });
  return Effect.runPromise(publishEffect(root, plan, work, request));
}

export function publishToHost(root: string, plan: Plan, work: Work) {
  const request: GitCall<HostTransport> = (name, ...args) => callInEffect(root, name, ...args);
  return publishEffect(root, plan, work, request);
}

/** The first failed step ends the plan. No completed Git operation is undone. */
function publishEffect<R>(root: string, plan: Plan, work: Work, call: GitCall<R>) {
  return Effect.gen(function* () {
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
    const update = (patch: Partial<Run>) => show(root, (run = { ...run, ...patch }));
    const mark = (id: StepId | undefined, patch: Partial<Step>) =>
      update({ steps: run.steps.map((step) => (step.id === id ? { ...step, ...patch } : step)) });

    const refresh = Effect.tryPromise({ try: () => work.refresh(), catch: failed });
    /** Only operations with an explicit host cancellation command can be interrupted. */
    function stoppable<A>(task: Effect.Effect<A, Error, R>, cancel: Effect.Effect<unknown, Error, R>) {
      return Effect.gen(function* () {
        const stop = yield* Deferred.make<void>();
        const cancelStep = () => {
          if (run.cancel !== cancelStep) return;
          update({ cancel: undefined });
          Deferred.doneUnsafe(stop, Effect.void);
        };
        update({ cancel: cancelStep });
        return yield* Effect.raceFirst(
          task.pipe(Effect.onInterrupt(() => cancel.pipe(Effect.timeout(CANCEL_WAIT), Effect.ignore))),
          Deferred.await(stop).pipe(Effect.andThen(fail("Stopped."))),
        ).pipe(Effect.ensuring(Effect.sync(() => update({ cancel: undefined }))));
      });
    }
    function step(id: StepId, text: string, task: Effect.Effect<string, Error, R>) {
      return Effect.gen(function* () {
        if (!ids.includes(id)) return;
        mark(id, { state: "running", text });
        const result = yield* task;
        mark(id, { text: result, state: "done" });
      });
    }

    let branch = work.branch;
    let message = work.message.trim();
    const read = Effect.fn("Publish.read")(function* () {
      const { branch: current, checkout } = yield* call("git");
      if (!checkout) return yield* fail("This folder is not a Git repository.");
      if (current !== branch) return yield* fail(`${branch} is no longer checked out.`);
      if (checkout.readOnly) return yield* fail(checkout.readOnly);
      return checkout;
    });
    /** The files to commit must be the ones that were on screen, and that the message describes. */
    const unchanged = Effect.fn("Publish.unchanged")(function* () {
      const now = yield* read();
      const { checkout: before } = work;
      if (before.staged.length ? now.index !== before.index : now.revision !== before.revision)
        return yield* fail(
          work.message.trim()
            ? "Git status changed. Review the files and try again."
            : "The files changed while the message was written. Review both and commit again.",
        );
    });
    const stageAll = Effect.fn("Publish.stageAll")(function* () {
      const checkout = yield* read();
      if (checkout.staged.length) return checkout;
      const held = heldBack(checkout);
      const paths = checkout.unstaged
        .filter((file) => !file.unavailable && !held.includes(file.path))
        .map((file) => file.path);
      if (!paths.length)
        return yield* fail(
          held.length
            ? "The names of the new files suggest secrets. Check the ones to commit."
            : "There is nothing to commit.",
        );
      if (paths.some(work.dirty)) return yield* fail("Save your unsaved files first.");
      yield* call("gitAction", { kind: "stage", paths, revision: checkout.revision });
      if (held.length)
        update({
          notes: ["Not committed, because the name suggests secrets: " + held.join(", "), ...run.notes],
        });
      return yield* read();
    });

    update({});
    const execute = Effect.gen(function* () {
      yield* step(
        "message",
        "Writing the message…",
        Effect.gen(function* () {
          if (
            !work.checkout.staged.length &&
            work.checkout.unstaged.some((file) => work.dirty(file.path))
          )
            return yield* fail("Save your unsaved files first.");
          const written = yield* stoppable(
            call("generateCommitMessage", thread.id, thread.provider, thread.account),
            call("cancelCommitMessage", thread.id),
          );
          message = written.message;
          work.keep(branch, message);
          const held = work.checkout.staged.length ? [] : heldBack(work.checkout);
          const unsent = written.skipped.filter((path) => !held.includes(path));
          if (unsent.length)
            update({ notes: ["Not sent, because the name suggests secrets: " + unsent.join(", ")] });
          return "Wrote the message";
        }),
      );
      if (plan.commit) yield* unchanged();
      yield* step(
        "branch",
        "Creating a branch…",
        Effect.gen(function* () {
          const { local, remote } = yield* call("branches");
          const taken = [
            ...local.map((item) => item.name),
            ...remote.map((name) => name.slice(name.indexOf("/") + 1)),
          ];
          const name = featureBranch(message.split("\n", 1)[0], taken);
          yield* call("branchAction", { kind: "create", name });
          branch = name;
          work.keep(branch, message);
          return "Created " + name;
        }),
      );
      yield* step(
        "commit",
        "Committing…",
        Effect.gen(function* () {
          const { revision } = yield* stageAll();
          yield* call("gitAction", { kind: "commit", revision, message, options });
          work.committed(work.branch);
          work.committed(branch);
          yield* Effect.forkChild(Effect.ignore(refresh));
          return `Committed “${message.split("\n", 1)[0]}”`;
        }),
      );
      yield* step(
        "push",
        "Pushing…",
        Effect.gen(function* () {
          const { head } = yield* read();
          yield* stoppable(call("push", head), call("cancelPush"));
          return "Pushed " + branch;
        }),
      );
      yield* step(
        "pull",
        "Preparing the pull request…",
        Effect.gen(function* () {
          const { existing, base, head, commits, ...found } = yield* call("pullDraft");
          if (existing) {
            work.link(existing);
            return `#${existing.number} is open for this branch`;
          }
          if (found.branch !== branch) return yield* fail(`${branch} is no longer checked out.`);
          if (branch === base)
            return yield* fail(`Pull requests go into ${base}. Switch to another branch first.`);
          if (!commits) return yield* fail(`There are no commits that ${base} does not have.`);
          mark("pull", { text: "Writing the pull request…" });
          const { title, body, skipped } = yield* stoppable(
            call("generatePullText", thread.id, thread.provider, base, thread.account),
            call("cancelPullText", thread.id),
          );
          if (skipped.length)
            update({
              notes: [
                ...run.notes,
                "Not sent, because the name suggests secrets: " + skipped.join(", "),
              ],
            });
          mark("pull", { text: "Opening the pull request…" });
          const pull = yield* call("createPull", { head, branch, base, title, body, draft: false });
          work.link(pull);
          return `Opened #${pull.number} ${pull.title}`;
        }),
      );
    });
    const report = (error: Error) =>
      Effect.sync(() => {
        const at = run.steps.find((step) => step.state !== "done")?.id;
        mark(at, { state: "failed", text: at && titles[at] });
        update({ problem: error.message });
      });
    yield* execute.pipe(
      Effect.catch(report),
      Effect.andThen(refresh.pipe(Effect.catch((error) => (run.problem ? Effect.void : report(error))))),
      Effect.ensuring(Effect.sync(() => update({ active: false, cancel: undefined }))),
    );
    if (!run.problem && !run.notes.length)
      yield* Effect.forkDetach(
        Effect.sleep(SHOWN).pipe(
          Effect.map(() => {
            if (runs.get(root) === run) show(root);
          }),
        ),
      );
    return run;
  });
}
