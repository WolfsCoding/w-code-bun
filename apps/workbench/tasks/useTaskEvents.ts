import { useEffect, useRef, useState } from "react";
import type { ActiveTurn, Thread } from "../../../packages/protocol";
import { call } from "../api";

/**
 * Listens to the host's scheduler. `adopt` gets the threads that scheduled runs created and no
 * saved state holds yet, with their turns that still run. The number returned changes whenever
 * tasks or their runs changed.
 */
export function useTaskEvents(adopt: (threads: Thread[], turns: ActiveTurn[]) => void) {
  const [version, setVersion] = useState(0);
  const latest = useRef(adopt);
  latest.current = adopt;
  useEffect(() => {
    let live = true;
    void (async () => {
      for (let seen = 0; live;) {
        try {
          const events = await call("taskEvents", seen);
          if (!live) return;
          seen = events.version;
          setVersion(seen);
          if (events.threads.length) latest.current(events.threads, events.activeTurns);
        } catch {
          // The host closed, or this window has no scheduled tasks.
          return;
        }
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  return version;
}
