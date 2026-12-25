import { tmpdir } from "node:os";
import { commandLine, envOf, toLaunch, type Launch } from "./launch";
import type { UsageWindow } from "./limits";
import { list, record, text } from "./logs/values";
import { stopProcess } from "./process";

const windowKinds: Record<string, { label: string; minutes: number }> = {
  "5h": { label: "Session", minutes: 5 * 60 },
  weekly: { label: "Weekly", minutes: 7 * 24 * 60 },
};

/** Gemini models and the others are metered apart, so the others' windows carry their name. */
export function antigravityWindows(output: string): UsageWindow[] | undefined {
  let answer: unknown;
  try {
    answer = JSON.parse(output);
  } catch {
    return;
  }
  const { status, command } = record(answer);
  const { name, data } = record(command);
  if (status !== "SUCCESS" || name !== "usage") return;
  return list(record(data).groups).flatMap((group) => {
    const family = text(group.name).replace(/\s+models$/i, "");
    return list(group.buckets).flatMap((bucket): UsageWindow[] => {
      const left = bucket.remaining_fraction;
      if (typeof left !== "number" || !Number.isFinite(left)) return [];
      const kind = windowKinds[text(bucket.window)];
      const label = kind?.label ?? (text(bucket.name) || "Quota");
      const other = /^gemini$/i.test(family) || !family ? "" : " · " + family;
      const resetsAt = Date.parse(text(bucket.reset_time));
      return [
        {
          label: label + other,
          usedPercent: Math.min(100, Math.max(0, Math.round((1 - left) * 1000) / 10)),
          ...(kind && { minutes: kind.minutes }),
          // A window that has not started reports the first day of 1970.
          ...(resetsAt > 0 && { resetsAt }),
        },
      ];
    });
  });
}

export async function antigravityLimits(how: string[] | Launch, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const launch = toLaunch(how);
  const child = Bun.spawn(commandLine(launch, ["usage", "--json"]), {
    cwd: tmpdir(),
    env: { ...envOf(launch), AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stop = () => stopProcess(child);
  const timer = setTimeout(stop, 30000);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const [output, problem, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) {
      if (/please sign in/i.test(problem))
        return { error: "Sign in with Google under Settings → Providers to see its limits." };
      if (/unexpected argument "usage"/.test(problem))
        return { error: "Update Antigravity to 1.5.22 or newer to see its limits." };
      throw Error("No limits");
    }
    const windows = antigravityWindows(output);
    if (!windows) throw Error("No limits");
    return { windows };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    stop();
  }
}
