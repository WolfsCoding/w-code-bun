import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { checkedEvent, describeError, type LogEvent, type Problem } from "@w-code/diagnostics";

const LARGEST = 1024 * 1024;
const SHOWN = 200;
const REPEAT = 60000;

type Unstamped<Event> = Event extends unknown ? Omit<Event, "time"> : never;

/**
 * The app's own log, one JSON line per event. It stays on this computer, and what an event can
 * hold is fixed by its type, so the log has nothing private to leave out later. A full file
 * becomes the one kept before it.
 */
export function eventLog(file: string) {
  const old = file + ".old";
  const lines = (path: string) => {
    try {
      return readFileSync(path, "utf8").split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  const parsed = (line: string) => {
    try {
      return checkedEvent(JSON.parse(line));
    } catch {
      return; // The app ended while it wrote this line.
    }
  };
  let closed = false;
  // The same failure can come from a poll every second.
  const recent = new Map<string, number>();
  function add(event: Unstamped<LogEvent>) {
    if (closed) return;
    const time = Date.now();
    if ("problem" in event && event.event !== "turn") {
      const key = JSON.stringify(event);
      if (time - (recent.get(key) ?? -Infinity) < REPEAT) return;
      if (recent.size > 500) recent.clear();
      recent.set(key, time);
    }
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > LARGEST) renameSync(file, old);
      appendFileSync(file, JSON.stringify({ time, ...event }) + "\n", { mode: 0o600 });
    } catch {
      // A full or read-only disk must not stop the app.
    }
  }
  const last = parsed(lines(file).at(-1) ?? "");
  if (last && last.event !== "stop") add({ event: "unclean" });
  add({ event: "start" });
  const crash = (error: unknown) => add({ event: "crash", problem: describeError(error) });
  // Only watches. The app ends on the error as it would without this.
  process.on("uncaughtExceptionMonitor", crash);
  return {
    turn: (turn: Omit<Extract<LogEvent, { event: "turn" }>, "time" | "event">) =>
      add({ event: "turn", ...turn }),
    request: (method: string, error: unknown) =>
      add({ event: "request", method, problem: describeError(error) }),
    page: (problem: Problem) => add({ event: "page", problem }),
    stall: (where: "host" | "window", seconds: number) =>
      add({ event: "stall", where, seconds: Math.round(seconds) }),
    /** Newest first. */
    list() {
      const events = lines(file).slice(-SHOWN);
      const before = events.length < SHOWN ? lines(old).slice(events.length - SHOWN) : [];
      return [...before, ...events].flatMap((line) => parsed(line) ?? []).reverse();
    },
    size: () =>
      [file, old].reduce((sum, path) => sum + (statSync(path, { throwIfNoEntry: false })?.size ?? 0), 0),
    clear() {
      for (const path of [file, old]) rmSync(path, { force: true });
      recent.clear();
      add({ event: "start" });
    },
    close() {
      add({ event: "stop" });
      closed = true;
      process.off("uncaughtExceptionMonitor", crash);
    },
  };
}
