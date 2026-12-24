import { useEffect, useRef, useState } from "react";
import type { SnapShot } from "../../../packages/snapshots";
import { call } from "../app/api";

/** Takes each SnapShot from the desktop shell once. Returns why the shortcuts do not work. */
export function useSnapShots(
  available: boolean | undefined,
  attach: (shot: SnapShot) => void,
  notify: (message: string) => void,
) {
  const [problem, setProblem] = useState("");
  const latest = useRef({ attach, notify });
  latest.current = { attach, notify };
  useEffect(() => {
    if (!available) return;
    let live = true;
    void (async () => {
      for (let seen = 0; live;) {
        try {
          const events = await call("snapShots", seen);
          if (!live) return;
          seen = events.version;
          setProblem(events.problem);
          if (events.problem) latest.current.notify(events.problem);
          for (const shot of events.taken) latest.current.attach(shot);
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  return problem;
}
