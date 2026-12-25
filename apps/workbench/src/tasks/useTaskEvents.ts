import { useEffect, useRef, useState } from "react";
import { nextEvents } from "../app/api";
import { followTasks, type TaskEvents } from "./model";

/**
 * Listens to the host's scheduler. `adopt` gets the threads that scheduled runs created and no
 * saved state holds yet, with their turns that still run, and the turns they started in other
 * threads. The number returned changes whenever tasks or their runs changed.
 */
export function useTaskEvents(adopt: (events: TaskEvents) => void) {
  const [version, setVersion] = useState(0);
  const latest = useRef(adopt);
  latest.current = adopt;
  useEffect(() => {
    const stop = new AbortController();
    void followTasks(
      (seen) => nextEvents("taskEvents", seen, stop.signal),
      (events) => {
        setVersion(events.version);
        if (events.threads.length || events.continued.length) latest.current(events);
      },
      () => new Promise((resolve) => setTimeout(resolve, 2000)),
      () => !stop.signal.aborted,
    );
    return () => stop.abort();
  }, []);
  return version;
}
