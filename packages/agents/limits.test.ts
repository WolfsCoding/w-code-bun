import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  cachedLimits,
  claudeWindows,
  codexWindows,
  readLimitsWith,
  type ProviderLimits,
} from "./limits";

const snapshot = {
  limitId: "codex",
  planType: "plus",
  primary: { usedPercent: 12.5, windowDurationMins: 300, resetsAt: 1_800_000_000 },
  secondary: { usedPercent: 140, windowDurationMins: 10080, resetsAt: null },
};

test("Codex windows are named by their length and prefer the account's own limit", () => {
  expect(
    codexWindows({
      rateLimits: { ...snapshot, limitId: "codex-other", primary: { usedPercent: 99 } },
      rateLimitsByLimitId: { codex: snapshot },
    }),
  ).toEqual([
    { label: "5-hour", usedPercent: 12.5, minutes: 300, resetsAt: 1_800_000_000_000 },
    { label: "Weekly", usedPercent: 100, minutes: 10080 },
  ]);
  // Older CLIs send no duration: paid plans have a 5-hour window, free plans a monthly one.
  expect(codexWindows({ rateLimits: { primary: { usedPercent: 3 }, secondary: null } })).toEqual([
    { label: "5-hour", usedPercent: 3, minutes: 300 },
  ]);
  expect(codexWindows({ rateLimits: { planType: "free", primary: { usedPercent: 3 } } })).toEqual([
    { label: "Monthly", usedPercent: 3, minutes: 43200 },
  ]);
  expect(codexWindows({ rateLimits: { limitId: "one-model", primary: { usedPercent: 3 } } })).toEqual(
    [],
  );
  expect(codexWindows({ rateLimits: null })).toEqual([]);
});

test("Claude windows come from its usage answer, and an account without them reports none", () => {
  expect(
    claudeWindows({
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 41, resets_at: "2026-12-22T15:00:00.000Z" },
        seven_day: { utilization: 8, resets_at: null },
      },
    }),
  ).toEqual([
    { label: "5-hour", usedPercent: 41, minutes: 300, resetsAt: Date.UTC(2026, 11, 22, 15) },
    { label: "Weekly", usedPercent: 8, minutes: 10080 },
  ]);
  expect(
    claudeWindows({
      rate_limits_available: true,
      rate_limits: { five_hour: null, seven_day: { utilization: null } },
    }),
  ).toEqual([]);
  expect(claudeWindows({ rate_limits_available: false, rate_limits: null })).toBeUndefined();
});

test("Claude is asked for its limits in restricted mode, without MCP servers or skills", async () => {
  const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");
  const read = await readLimitsWith((provider) =>
    provider === "claude" ? [process.execPath, fake, provider, "limits"] : undefined,
  );
  expect(read).toMatchObject([
    { provider: "claude", windows: [{ label: "5-hour", usedPercent: 41, minutes: 300 }] },
  ]);
});

test("limits are read once for callers in a row, and again when stale or asked fresh", async () => {
  let time = 1000;
  let reads = 0;
  const answer = Promise.withResolvers<ProviderLimits[]>();
  const limits = cachedLimits(
    () => {
      reads++;
      return reads === 1 ? answer.promise : Promise.resolve([]);
    },
    60000,
    () => time,
  );
  const first = limits();
  // A fresh read asked for while one runs waits for that one.
  const second = limits(true);
  expect(reads).toBe(1);
  const list: ProviderLimits[] = [{ provider: "claude", checkedAt: time, error: "Not signed in." }];
  answer.resolve(list);
  expect(await first).toBe(list);
  expect(await second).toBe(list);
  time += 59999;
  expect(await limits()).toBe(list);
  expect(reads).toBe(1);
  expect(await limits(true)).toEqual([]);
  expect(reads).toBe(2);
  time += 60000;
  await limits();
  expect(reads).toBe(3);
});
