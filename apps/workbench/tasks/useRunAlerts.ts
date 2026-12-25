import { useEffect, useRef } from "react";
import { call } from "../app/api";
import { t } from "../i18n";
import { needsYou } from "./model";

/**
 * Tells the user when a run of a workflow starts to wait for them. `version` changes whenever runs
 * did. What waits already when the app opens is told once too, as nobody saw it happen.
 */
export function useRunAlerts(version: number, alert: (message: string, run: number) => void) {
  const known = useRef(new Set<string>());
  const latest = useRef(alert);
  latest.current = alert;
  useEffect(() => {
    let live = true;
    call("tasks").then(
      ({ tasks }) => {
        if (!live) return;
        const waiting = needsYou(tasks).map(({ task, run, asking }) => ({
          key: [run.id, ...asking.map(({ step }) => step)].join(),
          run: run.id,
          text: asking.length
            ? t("“{name}” asks you something. Answer in Settings, under Workflows.", { name: task.name })
            : t("“{name}” is paused. See Settings, under Workflows.", { name: task.name }),
        }));
        for (const { key, text, run } of waiting) if (!known.current.has(key)) latest.current(text, run);
        known.current = new Set(waiting.map(({ key }) => key));
      },
      // The page of workflows says why the list cannot be read.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [version]);
}
