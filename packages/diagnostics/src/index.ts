import { providerIds, providerNames, type Provider } from "@w-code/agents/providers";

/** What is kept of an error. Never its message, which can hold a prompt, a path, a token or an answer. */
export type Problem = {
  name: string;
  code?: string;
  /** The innermost calls, as function and place in the app's own code. */
  at: string[];
};
const outcomes = ["completed", "failed", "stopped"] as const;
const places = ["host", "window"] as const;
/** A line of the app's log. Every part is a number, one of a few words, or checked to be a name in code. */
export type LogEvent = { time: number } & (
  | { event: "start" | "stop" | "unclean" }
  | { event: "crash" | "page"; problem: Problem }
  | { event: "stall"; where: (typeof places)[number]; seconds: number }
  | { event: "request"; method: string; problem: Problem }
  | {
      event: "turn";
      provider: Provider;
      outcome: (typeof outcomes)[number];
      seconds: number;
      problem?: Problem;
    }
);
export type ProcessInfo = {
  pid: number;
  name: string;
  depth: number;
  /** A share of all cores, in percent. */
  cpu: number;
  memory: number;
  /** When it started. With the number it names one process, as numbers are used again. */
  started: number;
  /** Whether the user can end it. The app and its window are not. */
  stoppable: boolean;
};
/** What the app and everything it started used at one time. */
export type ResourceSample = { time: number; cpu: number; memory: number };
/** What runs low on this computer, and since when. */
export type LowResources = {
  memory?: { since: number; free: number };
  /** `drive` is the letter on Windows. */
  disk?: { since: number; free: number; drive?: string };
};
export type Diagnostics = {
  time: number;
  app: string;
  desktop: boolean;
  runtime: string;
  system: string;
  cores: number;
  memory: { total: number; free: number };
  /** Seconds since the app started. */
  uptime: number;
  /** Versions of the command line tools that were found. */
  tools: [name: string, version: string][];
  /** The app and everything it started. Undefined when the system did not list them. */
  processes?: ProcessInfo[];
  /** Newest first. */
  events: LogEvent[];
};

const DEEPEST = 6;
const namePattern = /^(Error|[A-Z][A-Za-z]{0,40}(Error|Exception))$/;
const codePattern = /^(E[A-Z0-9]{2,30}|(ERR|SQLITE)_[A-Z0-9_]{1,50}|\d{1,6})$/;
const placePattern = /^[\w$.<>]{1,60} \([\w.-]{1,60}\.[cm]?[jt]sx?(:\d{1,8}){1,2}\)$/;
const methodPattern = /^[A-Za-z]{1,40}$/;

export function describeError(error: unknown): Problem {
  if (!(error instanceof Error)) return { name: "Error", at: [] };
  const { message } = error;
  const stack = typeof error.stack === "string" ? error.stack : "";
  // The stack starts with the message, which can itself hold lines that look like calls.
  const start = stack.indexOf(message);
  const calls = !message || start < 0 ? [] : stack.slice(start + message.length).split("\n");
  const code = String((error as { code?: unknown }).code ?? "");
  return {
    name: namePattern.test(error.name) ? error.name : "Error",
    ...(codePattern.test(code) && { code }),
    at: calls
      .flatMap((line) => {
        const [, name = "<anonymous>", place = ""] =
          /^\s*at (?:async )?(?:new )?(?:([^\s()]+) \()?(.*?)\)?$/.exec(line) ?? [];
        const [, file = "", number = ""] = /([^\\/]+?):(\d+(?::\d+)?)$/.exec(place) ?? [];
        const call = `${name} (${file}:${number})`;
        return placePattern.test(call) ? [call] : [];
      })
      .slice(0, DEEPEST),
  };
}

const record = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const matches = (value: unknown, pattern: RegExp) => typeof value === "string" && pattern.test(value);

/** Takes over a problem from the page or the log file only as far as it has the shape of one. */
export function checkedProblem(value: unknown): Problem {
  const { name, code, at } = record(value);
  return {
    name: matches(name, namePattern) ? (name as string) : "Error",
    ...(matches(code, codePattern) && { code: code as string }),
    at: Array.isArray(at) ? at.filter((place) => matches(place, placePattern)).slice(0, DEEPEST) : [],
  };
}

/** Undefined for a line that is no event of this log. */
export function checkedEvent(value: unknown): LogEvent | undefined {
  const { time, event, method, provider, outcome, seconds, problem, where } = record(value);
  if (typeof time !== "number" || !Number.isFinite(time)) return;
  switch (event) {
    case "start":
    case "stop":
    case "unclean":
      return { time, event };
    case "crash":
    case "page":
      return { time, event, problem: checkedProblem(problem) };
    case "stall": {
      const place = places.find((item) => item === where);
      return place && typeof seconds === "number" ? { time, event, where: place, seconds } : undefined;
    }
    case "request":
      if (!matches(method, methodPattern)) return;
      return { time, event, method: method as string, problem: checkedProblem(problem) };
    case "turn": {
      const by = providerIds.find((item) => item === provider);
      const how = outcomes.find((item) => item === outcome);
      if (!by || !how || typeof seconds !== "number") return;
      return {
        time,
        event,
        provider: by,
        outcome: how,
        seconds,
        ...(problem !== undefined && { problem: checkedProblem(problem) }),
      };
    }
  }
}

export function eventText(event: LogEvent) {
  switch (event.event) {
    case "start":
      return "W Code started";
    case "stop":
      return "W Code closed";
    case "unclean":
      return "W Code did not close normally before the next start";
    case "crash":
      return "W Code's host stopped on an error";
    case "page":
      return "The window hit an error";
    case "stall":
      return event.where === "host"
        ? `W Code's host stood still for ${duration(event.seconds)}, or the computer slept`
        : `The window did not answer for ${duration(event.seconds)} and was loaded again`;
    case "request":
      return `The request ${event.method} was refused or failed`;
    case "turn":
      return `${providerNames[event.provider]} turn ${
        { completed: "finished", failed: "failed", stopped: "was stopped" }[event.outcome]
      } after ${duration(event.seconds)}`;
  }
}
export const problemText = ({ name, code, at }: Problem) =>
  [name + (code ? " " + code : ""), ...at.map((place) => "at " + place)].join(" ");

export function duration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  if (!minutes) return Math.round(seconds) + " s";
  return minutes < 60 ? minutes + " min" : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
export function formatBytes(bytes: number) {
  let unit = 0;
  while (bytes >= 1024 && unit < 4) {
    bytes /= 1024;
    unit++;
  }
  return bytes.toFixed(bytes >= 100 || !unit ? 0 : 1) + " " + ["B", "KB", "MB", "GB", "TB"][unit];
}
export const processTotals = (processes: ProcessInfo[]) => {
  const sum = (part: "cpu" | "memory") => processes.reduce((all, item) => all + item[part], 0);
  return `${processes.length} ${processes.length === 1 ? "process" : "processes"}, ${sum("cpu").toFixed(1)}% CPU, ${formatBytes(sum("memory"))}`;
};
export const systemLines = (report: Diagnostics) => [
  `W Code ${report.app} ${report.desktop ? "for desktop" : "in a browser"}, ${report.runtime}`,
  `${report.system}, ${report.cores} cores, ${formatBytes(report.memory.total)} memory with ${formatBytes(report.memory.free)} free`,
  "Running for " + duration(report.uptime),
  report.tools.map(([name, version]) => name + " " + version).join(", ") ||
    "No version of Codex, Claude Code or Git found",
];

export const leftOut =
  "Prompts, answers, file contents, folder names, addresses, tokens, command lines and the text of error messages are left out.";

/** The report as the user copies or saves it. */
export function reportText(report: Diagnostics) {
  const when = (time: number) => new Date(time).toISOString().replace("T", " ").slice(0, 19);
  const { processes, events } = report;
  return [
    "W Code diagnostics, " + when(report.time) + " UTC",
    leftOut,
    "",
    ...systemLines(report),
    "",
    processes ? "Processes: " + processTotals(processes) : "The system did not list the processes.",
    ...(processes ?? []).map(
      ({ pid, name, depth, cpu, memory }) =>
        `${String(pid).padStart(8)} ${(cpu.toFixed(1) + "%").padStart(7)} ${formatBytes(memory).padStart(9)}  ${"  ".repeat(depth)}${name}`,
    ),
    "",
    events.length ? "Events, newest first:" : "No events.",
    ...events.map(
      (event) =>
        when(event.time) +
        "  " +
        eventText(event) +
        ("problem" in event && event.problem ? ": " + problemText(event.problem) : ""),
    ),
    "",
  ].join("\n");
}
