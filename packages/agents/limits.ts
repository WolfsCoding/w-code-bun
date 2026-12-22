import { tmpdir } from "node:os";
import { commandFor, stopProcess, type Provider } from "./index";

export type UsageWindow = {
  label: string;
  usedPercent: number;
  minutes?: number;
  resetsAt?: number;
};
/** What a provider's CLI says about the signed-in account's allowance. Never a token or a name. */
export type ProviderLimits = { provider: Provider; checkedAt: number } & (
  { windows: UsageWindow[] } | { error: string }
);

const HOUR = 60;
const WEEK = 7 * 24 * HOUR;
const MONTH = 30 * 24 * HOUR;
const label = (minutes: number) =>
  minutes >= MONTH ? "Monthly" : minutes >= WEEK ? "Weekly" : Math.round(minutes / HOUR) + "-hour";
const percent = (value: number) => Math.min(100, Math.max(0, value));

type CodexWindow = {
  usedPercent?: unknown;
  windowDurationMins?: unknown;
  resetsAt?: unknown;
} | null;
type CodexSnapshot = {
  limitId?: string | null;
  planType?: string | null;
  primary?: CodexWindow;
  secondary?: CodexWindow;
};
// Codex names its windows by position. Without a duration, paid plans have a 5-hour and a
// weekly window, and the free plans a monthly one.
export function codexWindows(result: {
  rateLimits?: CodexSnapshot | null;
  rateLimitsByLimitId?: Record<string, CodexSnapshot | undefined> | null;
}): UsageWindow[] {
  const snapshot = result.rateLimitsByLimitId?.codex ?? result.rateLimits;
  // A limit of one model is not the account's allowance.
  if (!snapshot || (snapshot.limitId && snapshot.limitId !== "codex")) return [];
  const monthly = snapshot.planType === "free" || snapshot.planType === "go";
  const windows: UsageWindow[] = [];
  for (const [window, fallback] of [
    [snapshot.primary, monthly ? MONTH : 5 * HOUR],
    [snapshot.secondary, WEEK],
  ] as const) {
    if (!window || typeof window.usedPercent !== "number" || !Number.isFinite(window.usedPercent))
      continue;
    const minutes = typeof window.windowDurationMins === "number" ? window.windowDurationMins : fallback;
    windows.push({
      label: label(minutes),
      usedPercent: percent(window.usedPercent),
      minutes,
      ...(typeof window.resetsAt === "number" && window.resetsAt > 0
        ? { resetsAt: window.resetsAt * 1000 }
        : {}),
    });
  }
  return windows;
}

type ClaudeWindow = { utilization?: unknown; resets_at?: unknown } | null;
/** Undefined when the account has no rate limits to report, as with an API key. */
export function claudeWindows(response: {
  rate_limits_available?: boolean;
  rate_limits?: { five_hour?: ClaudeWindow; seven_day?: ClaudeWindow } | null;
}): UsageWindow[] | undefined {
  const limits = response.rate_limits;
  if (!response.rate_limits_available || !limits) return;
  const windows: UsageWindow[] = [];
  for (const [window, minutes] of [
    [limits.five_hour, 5 * HOUR],
    [limits.seven_day, WEEK],
  ] as const) {
    if (!window || typeof window.utilization !== "number") continue;
    const resetsAt = typeof window.resets_at === "string" ? Date.parse(window.resets_at) : NaN;
    windows.push({
      label: label(minutes),
      usedPercent: percent(window.utilization),
      minutes,
      ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
    });
  }
  return windows;
}

type Frame = Record<string, unknown>;
// Starts the CLI, writes requests and hands every JSON line to `read` until it returns a value.
async function ask<T>(
  executable: string[],
  signal: AbortSignal | undefined,
  first: Frame,
  read: (frame: Frame, send: (frame: Frame) => void) => T | undefined,
): Promise<T> {
  signal?.throwIfAborted();
  const [binary, ...args] = executable;
  const child = Bun.spawn(commandFor(binary, args), {
    cwd: tmpdir(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  const send = (frame: Frame) => {
    child.stdin.write(JSON.stringify(frame) + "\n");
    void child.stdin.flush();
  };
  const stop = () => stopProcess(child);
  const timer = setTimeout(stop, 20000);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    send(first);
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of child.stdout) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let frame: unknown;
        try {
          frame = JSON.parse(line);
        } catch {
          continue;
        }
        if (!frame || typeof frame !== "object") continue;
        const answer = read(frame as Frame, send);
        if (answer !== undefined) return answer;
      }
    }
    throw Error("No answer");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    stop();
  }
}

// `codex app-server` speaks JSON-RPC. Reading the limits asks the backend and runs no model.
function codexLimits(executable: string[], signal?: AbortSignal) {
  const hello = {
    id: 1,
    method: "initialize",
    params: { clientInfo: { name: "w-code-bun", title: "W Code Bun", version: "0" } },
  };
  return ask([...executable, "app-server"], signal, hello, (frame, send) => {
    if (frame.id === 1) {
      send({ method: "initialized" });
      send({ id: 2, method: "account/rateLimits/read" });
    } else if (frame.id === 2) {
      if (!frame.result || typeof frame.result !== "object") throw Error("No limits");
      return codexWindows(frame.result);
    }
  });
}

// The control request the Claude CLI answers for its own /usage. No message is sent, and
// restricted as in a turn, the CLI runs none of the user's hooks.
function claudeLimits(executable: string[], signal?: AbortSignal) {
  return ask(
    [
      ...executable,
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--restricted",
      "--strict-mcp-config",
      "--disable-slash-commands",
    ],
    signal,
    { type: "control_request", request_id: "usage", request: { subtype: "get_usage" } },
    (frame) => {
      if (frame.type !== "control_response") return;
      const outer = frame.response as { subtype?: string; response?: object } | undefined;
      if (outer?.subtype !== "success" || !outer.response) throw Error("No limits");
      return claudeWindows(outer.response) ?? null;
    },
  );
}

const names = { codex: "Codex", claude: "Claude Code" };
export async function readLimitsWith(
  find: (provider: Provider) => string[] | undefined,
  signal?: AbortSignal,
): Promise<ProviderLimits[]> {
  const readers = { codex: codexLimits, claude: claudeLimits };
  const installed = (["codex", "claude"] as const).flatMap((provider) => {
    const executable = find(provider);
    return executable ? [{ provider, executable }] : [];
  });
  return Promise.all(
    installed.map(async ({ provider, executable }): Promise<ProviderLimits> => {
      const windows = await readers[provider](executable, signal).catch(() => undefined);
      const checkedAt = Date.now();
      if (windows === undefined)
        return {
          provider,
          checkedAt,
          error: names[provider] + " did not report its limits. Check that the CLI is signed in.",
        };
      if (windows === null || !windows.length)
        return { provider, checkedAt, error: "This account has no usage windows to report." };
      return { provider, checkedAt, windows };
    }),
  );
}

/** Shares a read in flight and keeps its answer for `ttl` ms, unless a fresh one is asked for. */
export function cachedLimits(read: () => Promise<ProviderLimits[]>, ttl: number, now = Date.now) {
  let pending: Promise<ProviderLimits[]> | undefined;
  let last: { at: number; list: ProviderLimits[] } | undefined;
  return (fresh = false) => {
    if (pending) return pending;
    if (!fresh && last && now() - last.at < ttl) return Promise.resolve(last.list);
    return (pending = read()
      .then((list) => {
        last = { at: now(), list };
        return list;
      })
      .finally(() => (pending = undefined)));
  };
}

export function readLimits(signal?: AbortSignal) {
  return readLimitsWith((provider) => {
    const binary = Bun.which(provider);
    return binary ? [binary] : undefined;
  }, signal);
}
