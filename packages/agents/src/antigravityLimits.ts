import { Effect } from "effect";
import { tmpdir } from "node:os";
import { commandLine, envOf, toLaunch, type Launch } from "./launch";
import type { UsageWindow } from "./limits";
import { list, record, text } from "./logs/values";
import { AgentCli, agentCliLayer } from "./process";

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

export const antigravityLimitsEffect = Effect.fn("UsageLimits.antigravity")(function* (
  how: string[] | Launch,
) {
  const cli = yield* AgentCli;
  const launch = toLaunch(how);
  const {
    stdout: output,
    stderr: problem,
    code,
  } = yield* cli.capture(commandLine(launch, ["usage", "--json"]), {
    cwd: tmpdir(),
    env: { ...envOf(launch), AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    timeout: 30000,
  });
  if (code !== 0) {
    if (/please sign in/i.test(problem))
      return { error: "Sign in with Google under Settings → Providers to see its limits." };
    if (/unexpected argument "usage"/.test(problem))
      return { error: "Update Antigravity to 1.5.22 or newer to see its limits." };
    return yield* Effect.fail(Error("No limits"));
  }
  const windows = antigravityWindows(output);
  if (!windows) return yield* Effect.fail(Error("No limits"));
  return { windows };
});

export async function antigravityLimits(how: string[] | Launch, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return Effect.runPromise(antigravityLimitsEffect(how).pipe(Effect.provide(agentCliLayer)), { signal });
}
