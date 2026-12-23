import { useEffect, useRef, useState } from "react";
import type { ProjectAction, Thread } from "../../../packages/protocol";
import { call } from "../api";
import { isBlank } from "../state";
import type { useTerminal } from "../terminal";

/** Shows a page the user's project serves. */
export function openPreview(url: string) {
  const page = window.open(url, "_blank");
  if (page) page.opener = null;
  return !!page;
}

/**
 * The actions that run by themselves: in a new worktree, and when a thread settles. Each shows its
 * output in a terminal of the thread it belongs to.
 */
export function useActionRuns({
  terminal,
  threads,
  rootOf,
  actionsOf,
  sendQueued,
  notify,
}: {
  terminal: ReturnType<typeof useTerminal>;
  threads: Thread[];
  rootOf: (thread: Thread) => string | undefined;
  actionsOf: (project: string) => ProjectAction[];
  /** Starts the first message that waits in this thread's queue. */
  sendQueued: (thread: Thread) => void;
  notify: (message: string) => void;
}) {
  const latest = useRef({ threads, sendQueued });
  latest.current = { threads, sendQueued };
  // The setup commands messages wait for, by thread. A failed one stays until it succeeds.
  const setups = useRef(new Map<string, Map<string, "running" | "failed">>());
  const [, render] = useState(0);
  const threadOf = (id: string) => latest.current.threads.find((thread) => thread.id === id);

  function preview(action: ProjectAction) {
    const { previewUrl, autoOpenPreview } = action;
    if (!previewUrl || !autoOpenPreview) return;
    call("previewReady", previewUrl).then(
      (ready) => {
        if (!ready) notify(`Nothing answers at ${previewUrl} yet, so the preview was not opened.`);
        else if (!openPreview(previewUrl))
          notify(`The preview of ${action.name} is ready. Open it from the actions menu.`);
      },
      () => {},
    );
  }

  function setUp(thread: Thread, root: string) {
    const { id } = thread;
    for (const action of actionsOf(thread.project)) {
      if (!action.runOnWorktreeCreate) continue;
      const waits = action.async === false;
      const state = setups.current.get(id) ?? new Map<string, "running" | "failed">();
      if (waits) setups.current.set(id, state.set(action.id, "running"));
      terminal.start(id, root, action, (code) => {
        if (code === 0) state.delete(action.id);
        else if (waits) state.set(action.id, "failed");
        if (code !== 0 && threadOf(id))
          notify(
            `${action.name} did not finish in the new worktree.` +
              (waits && threadOf(id)?.queue?.length ? " Your message still waits in the queue." : ""),
          );
        render((n) => n + 1);
        if (!waits || state.size) return;
        const ready = threadOf(id);
        if (ready?.queue?.length) latest.current.sendQueued(ready);
      });
      preview(action);
    }
    render((n) => n + 1);
  }

  const settling = useRef(Promise.resolve());
  function settled(thread: Thread) {
    const { id, worktree } = thread;
    const actions = actionsOf(thread.project);
    const stopped = new Set(actions.filter((item) => item.stopOnSettle).map((item) => item.id));
    terminal.end(id, (tab) => !!tab.action && stopped.has(tab.action.id));
    const root = rootOf(thread);
    const shared = threads.some(
      (other) => other.id !== id && other.worktree === worktree && !other.settled && !isBlank(other),
    );
    if (!worktree || !root || shared) return;
    // One at a time, as several threads can settle at once.
    for (const action of actions.filter((item) => item.runOnSettle))
      settling.current = settling.current.then(
        () =>
          new Promise((done) => {
            if (!threadOf(id)?.settled) return done();
            const tab = terminal.start(id, root, action, (code) => {
              if (code === 0) terminal.end(id, (item) => item.id === tab?.id);
              done();
            });
            if (!tab) done();
          }),
      );
  }
  const known = useRef(new Map<string, boolean>());
  useEffect(() => {
    const before = known.current;
    known.current = new Map(threads.map((thread) => [thread.id, thread.settled]));
    for (const thread of threads) if (thread.settled && before.get(thread.id) === false) settled(thread);
  }, [threads]);

  return {
    run(action: ProjectAction) {
      terminal.run(action);
      preview(action);
    },
    setUp,
    /** Whether messages of this thread wait for its worktree to be set up. */
    waiting: (id: string) => [...(setups.current.get(id)?.values() ?? [])].includes("running"),
  };
}
