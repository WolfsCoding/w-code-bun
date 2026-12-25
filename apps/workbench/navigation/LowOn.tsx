import { useEffect, useState } from "react";
import { CalendarClock, CircleCheck, Clock, TriangleAlert } from "lucide-react";
import { formatBytes, type LowResources } from "../../../packages/diagnostics";
import { resolveSnooze } from "../../../packages/preferences/snooze";
import { call } from "../app/api";
import { Popover } from "../ui/popover";

const EVERY = 30000;
const STORAGE = "wcb:low-resources";
const kinds = ["memory", "disk"] as const;
type Kind = (typeof kinds)[number];
/** Hides one kind until a time, or without one for as long as it stays low. */
type Hidden = Partial<Record<Kind, { since: number; until?: number }>>;

function saved(): Hidden {
  try {
    return JSON.parse(localStorage.getItem(STORAGE) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

const about: Record<Kind, (low: LowResources) => [title: string, text: string]> = {
  memory: ({ memory }) => [
    "Low on memory",
    `${formatBytes(memory?.free ?? 0)} left on this computer. Agents may slow down or stop responding. Stopping the process that uses the most helps the rest.`,
  ],
  disk: ({ disk }) => [
    "Almost out of disk space",
    `${formatBytes(disk?.free ?? 0)} left ${disk?.drive ? "on " + disk.drive + ", " : ""}where W Code keeps its data or a project is. Agents fail once it is full. Remove worktrees you no longer need.`,
  ],
};

/** A warning in the rail while this computer runs low on memory or disk space. */
export function LowOn({ show }: { show: (row: "processes" | "storage") => void }) {
  const [low, setLow] = useState<LowResources>({});
  const [hidden, setHidden] = useState(saved);
  const [anchor, open] = useState<HTMLElement>();
  useEffect(() => {
    // A host that is away or too old to answer has nothing to warn of.
    const read = () =>
      void call("lowResources").then(
        (next) => setLow({ ...next }),
        () => setLow({}),
      );
    read();
    const timer = setInterval(() => document.hidden || read(), EVERY);
    return () => clearInterval(timer);
  }, []);
  const now = Date.now();
  const shown = kinds.filter((kind) => {
    const { [kind]: state } = low;
    const { [kind]: hide } = hidden;
    return state && !(hide && (hide.until ? now < hide.until : hide.since === state.since));
  });
  if (!shown.length) return null;
  function hide(until?: number) {
    const next = { ...hidden };
    for (const kind of shown) next[kind] = { since: low[kind]!.since, until };
    localStorage.setItem(STORAGE, JSON.stringify(next));
    setHidden(next);
    open(undefined);
  }
  const [title] = about[shown[0]](low);
  const tomorrow = () => resolveSnooze({ kind: "at", day: "tomorrow", time: "09:00" }, new Date());
  return (
    <>
      <button
        className="wc-low"
        data-tip
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={({ currentTarget }) => open(anchor ? undefined : currentTarget)}
      >
        <TriangleAlert size={19} strokeWidth={1.6} />
      </button>
      {anchor && (
        <Popover
          anchor={anchor}
          side="left"
          align="end"
          label={title}
          className="wc-low-details"
          initialFocus="surface"
          onClose={() => open(undefined)}
        >
          {shown.map((kind) => {
            const [title, text] = about[kind](low);
            return (
              <section key={kind}>
                <h3>{title}</h3>
                <p>{text}</p>
              </section>
            );
          })}
          <button
            className="wc-low-show"
            onClick={() => {
              open(undefined);
              show(shown[0] === "memory" ? "processes" : "storage");
            }}
          >
            {shown[0] === "memory" ? "Show processes" : "Show storage"}
          </button>
          <div role="group" aria-label="Dismiss notice">
            <p>Dismiss notice</p>
            <button onClick={() => hide()}>
              <CircleCheck />
              Until it clears
            </button>
            <button onClick={() => hide(Date.now() + 60 * 60000)}>
              <Clock />
              For 1 hour
            </button>
            <button onClick={() => hide(tomorrow()?.time)}>
              <CalendarClock />
              Until tomorrow
            </button>
          </div>
        </Popover>
      )}
    </>
  );
}
