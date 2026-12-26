import { useEffect, useRef, useState } from "react";
import type { ProjectAction, Thread } from "@w-code/contracts";
import { call } from "../app/api";
import { isBlank } from "../app/state";
import type { useTerminal } from "../terminal";
import type { useProjectConfigs } from "./useProjectConfigs";

/** Shows a page the user's project serves. */
export function openPreview(url: string) {
  const page = window.open(url, "_blank");
  if (page) page.opener = null;
  return !!page;
}

type Setup = "asking" | "running" | "failed";
type Request = { project: string; actions: ProjectAction[]; answer: (allowed: boolean) => void };

/**
 * Runs project actions: picked by the user, in a new worktree, and when a thread settles. Each
 * shows its output in a terminal of the thread it belongs to. One the repository shares runs only
 * after the user allowed it.
 */
export function useActionRuns({
  terminal,
  threads,
  rootOf,
  configs,
  sendQueued,
  notify,
  report,
}: {
  terminal: ReturnType<typeof useTerminal>;
  threads: Thread[];
  rootOf: (thread: Thread) => string | undefined;
  configs: ReturnType<typeof useProjectConfigs>;
  /** Starts the first message that waits in this thread's queue. */
  sendQueued: (thread: Thread) => void;
  notify: (message: string) => void;
  report: (error: string) => void;
}) {
  const latest = useRef({ threads, sendQueued, terminal });
  latest.current = { threads, sendQueued, terminal };
  const enabled = terminal.profiles.length > 0;
  // The setup commands messages wait for, by thread. A failed one stays until it succeeds.
  const setups = useRef(new Map<string, Map<string, Setup>>());
  const [requests, setRequests] = useState<Request[]>([]);
  const [, render] = useState(0);
  const threadOf = (id: string) => latest.current.threads.find((thread) => thread.id === id);

  const ask = (project: string, actions: ProjectAction[]) =>
    new Promise<boolean>((resolve) => {
      const request: Request = {
        project,
        actions,
        answer(allowed) {
          setRequests((old) => old.filter((item) => item !== request));
          resolve(allowed);
        },
      };
      setRequests((old) => [...old, request]);
    });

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

  function sendWaiting(id: string) {
    render((n) => n + 1);
    if (setups.current.get(id)?.size) return;
    const ready = threadOf(id);
    if (ready?.queue?.length && !ready.settled) latest.current.sendQueued(ready);
  }

  async function setUp(thread: Thread, root: string) {
    if (!enabled) return;
    const { id, project } = thread;
    const state = new Map<string, Setup>([["", "asking"]]);
    setups.current.set(id, state);
    render((n) => n + 1);
    let actions = await configs.load(project);
    // Settling happens in the background, so its commands are asked about here too.
    const unknown = actions.filter(
      (action) => action.allowed === false && (action.runOnWorktreeCreate || action.runOnSettle),
    );
    if (unknown.length && !(await ask(project, unknown)))
      actions = actions.filter((action) => !unknown.includes(action));
    state.delete("");
    for (const action of actions) {
      if (!action.runOnWorktreeCreate) continue;
      const waits = action.async === false;
      if (waits) state.set(action.id, "running");
      latest.current.terminal.start(id, root, action, (code) => {
        if (code === 0) state.delete(action.id);
        else if (waits) state.set(action.id, "failed");
        if (code !== 0 && threadOf(id))
          report(
            `${action.name} did not finish in the new worktree.` +
              (waits && threadOf(id)?.queue?.length ? " Your message still waits in the queue." : ""),
          );
        if (waits) sendWaiting(id);
      });
      preview(action);
    }
    sendWaiting(id);
  }

  const settling = useRef(Promise.resolve());
  async function settled(thread: Thread) {
    const { id, project, worktree } = thread;
    const stopped = new Set(
      configs
        .actionsOf(project)
        .filter((item) => item.stopOnSettle)
        .map((item) => item.id),
    );
    terminal.end(id, (tab) => !!tab.action && stopped.has(tab.action.id));
    const root = rootOf(thread);
    const shared = threads.some(
      (other) => other.id !== id && other.worktree === worktree && !other.settled && !isBlank(other),
    );
    if (!enabled || !worktree || !root || shared) return;
    for (const action of await configs.load(project)) {
      if (!action.runOnSettle) continue;
      if (action.allowed === false) {
        report(`${action.name} did not run. Allow it under Settings → Projects first.`);
        continue;
      }
      // One at a time, as several threads can settle at once.
      settling.current = settling.current.then(
        () =>
          new Promise((done) => {
            if (!threadOf(id)?.settled) return done();
            const { start, end } = latest.current.terminal;
            const tab = start(id, root, action, (code) => {
              if (code === 0) end(id, (item) => item.id === tab?.id);
              done();
            });
            if (!tab) done();
          }),
      );
    }
  }
  const known = useRef(new Map<string, boolean>());
  useEffect(() => {
    const before = known.current;
    known.current = new Map(threads.map((thread) => [thread.id, thread.settled]));
    for (const thread of threads)
      if (thread.settled && before.get(thread.id) === false) void settled(thread);
  }, [threads]);

  return {
    /** Runs an action of the selected thread's project. */
    async run(action: ProjectAction, project: string) {
      if (action.allowed !== undefined) {
        const current = (await configs.load(project)).find((item) => item.id === action.id);
        if (!current) return notify(`${action.name} is no longer shared by this project.`);
        if (!current.allowed && !(await ask(project, [current]))) return;
        action = current;
      }
      latest.current.terminal.run(action);
      preview(action);
    },
    setUp,
    /** Whether messages of this thread wait for its worktree to be set up. */
    waiting: (id: string) =>
      [...(setups.current.get(id)?.values() ?? [])].some((state) => state !== "failed"),
    /** The first request to allow shared actions. */
    request: requests.at(0),
  };
}
