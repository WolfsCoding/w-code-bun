import { useEffect, useRef, useState } from "react";
import type { ActiveTurn, AgentEvents, AgentTurn, Project, State, Thread } from "@w-code/contracts";
import { withLink, withTurn } from "./agentEvents";
import { setLeftCommands } from "./leftCommands";
import { nextEvents } from "../app/api";

type Page = {
  threads: Thread[];
  status: Record<string, string>;
  rootOf: (thread: Thread) => string | undefined;
  set: (change: (state: State) => State) => void;
  follow: (turns: ActiveTurn[], threads: Thread[]) => void;
  /** Gets the project list after an agent changed it. */
  projects: (list: Project[]) => void;
};
/**
 * Shows what agents do in the app. The host starts their turns, and keeps a new thread until a
 * saved state holds it.
 */
export function useAgentEvents(page: Page) {
  const latest = useRef(page);
  latest.current = page;
  const [turns, setTurns] = useState<AgentTurn[]>([]);
  const seen = useRef(new Set<string>());
  function adopt(events: AgentEvents) {
    const { threads, rootOf, set, follow, projects } = latest.current;
    if (events.projects) projects(events.projects);
    setLeftCommands(events.commands);
    const known = new Set(threads.map((thread) => thread.id));
    const created = events.threads
      .filter((thread) => !known.has(thread.id) && rootOf(thread))
      .map((thread) =>
        events.turns.filter((turn) => turn.thread === thread.id).reduce(withTurn, thread),
      );
    if (created.length || events.links.length)
      set((state) => ({
        ...state,
        threads: [...created, ...state.threads].map((thread) => events.links.reduce(withLink, thread)),
      }));
    if (created.length) follow(events.activeTurns, created);
    const added = events.turns.filter((turn) => !seen.current.has(turn.id));
    for (const turn of added) seen.current.add(turn.id);
    if (added.length) setTurns((old) => [...old, ...added]);
  }
  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      for (let version = 0; !stop.signal.aborted;) {
        try {
          const events = await nextEvents("agentEvents", version, stop.signal);
          if (stop.signal.aborted) return;
          version = events.version;
          adopt(events);
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      }
    })();
    return () => stop.abort();
  }, []);
  const { threads, status, set, follow } = page;
  // The host can start a turn while the end of the one before it is still on its way here.
  useEffect(() => {
    const next = turns.find((turn) => !status[turn.thread] && threads.some((x) => x.id === turn.thread));
    if (!next) return;
    setTurns((old) => old.filter((turn) => turn !== next));
    const thread = withTurn(
      threads.find((x) => x.id === next.thread)!,
      next,
    );
    set((state) => ({
      ...state,
      threads: state.threads.map((x) => (x.id === next.thread ? withTurn(x, next) : x)),
    }));
    const answer = thread.messages.findLast((message) => message.turnId === next.id);
    if (answer?.role === "assistant" && !answer.finishedAt) follow([next], [thread]);
  }, [turns, status, threads]);
}
