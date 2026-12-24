import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cachedLimits,
  claudeWindows,
  codexClaim,
  codexResets,
  codexWindows,
  personOf,
  readLimitsWith,
  redeemer,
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
    { label: "Session", usedPercent: 12.5, minutes: 300, resetsAt: 1_800_000_000_000 },
    { label: "Weekly", usedPercent: 100, minutes: 10080 },
  ]);
  // Older CLIs send no duration: paid plans have a 5-hour window, free plans a monthly one.
  expect(codexWindows({ rateLimits: { primary: { usedPercent: 3 }, secondary: null } })).toEqual([
    { label: "Session", usedPercent: 3, minutes: 300 },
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
    { label: "Session", usedPercent: 41, minutes: 300, resetsAt: Date.UTC(2026, 11, 22, 15) },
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
  expect(read).toEqual([
    {
      provider: "claude",
      checkedAt: expect.any(Number),
      windows: [
        { label: "Session", usedPercent: 41, minutes: 300 },
        { label: "Fable", usedPercent: 73, minutes: 10080 },
      ],
    },
  ]);
});

// The shapes are those of T3 Code's claudeUsageLimits and cliproxyApi tests.
test("Claude's weekly windows of single models are named after the model", () => {
  const answer = {
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 54, resets_at: "2026-07-18T14:39:00+00:00" },
      seven_day: { utilization: 18.4, resets_at: "2026-07-24T08:59:00+00:00" },
      seven_day_opus: { utilization: 3, resets_at: null },
      model_scoped: [
        { display_name: "Fable", utilization: 73, resets_at: "2026-07-24T08:59:00Z" },
        { display_name: "Ghost", utilization: null, resets_at: null },
        { display_name: "  ", utilization: 9, resets_at: null },
        { utilization: 9 },
        "Fable",
        null,
      ],
      extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null },
      spend: { enabled: true, used: { amount_minor: 1 }, limit: { amount_minor: 2 } },
    },
  };
  const week = Date.UTC(2026, 6, 24, 8, 59);
  expect(claudeWindows(answer)).toEqual([
    { label: "Session", usedPercent: 54, minutes: 300, resetsAt: Date.UTC(2026, 6, 18, 14, 39) },
    { label: "Weekly", usedPercent: 18.4, minutes: 10080, resetsAt: week },
    { label: "Fable", usedPercent: 73, minutes: 10080, resetsAt: week },
  ]);
  // The usage endpoint's own list. A model named in both is one window, and only the weekly
  // kind with a model is a window this reader knows.
  expect(
    claudeWindows({
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 10, resets_at: null },
        seven_day: { utilization: 50, resets_at: "2099-01-01T00:00:00Z" },
        model_scoped: [{ display_name: "Fable", utilization: 80, resets_at: null }],
        limits: [
          {
            kind: "weekly_scoped",
            percent: 81,
            resets_at: null,
            scope: { model: { display_name: "Fable" } },
          },
          {
            kind: "weekly_scoped",
            percent: 120,
            resets_at: "2099-01-01T00:00:00Z",
            scope: { model: { display_name: "Opus" } },
          },
          { kind: "weekly_scoped", percent: 5, scope: { model: null } },
          { kind: "weekly_scoped", percent: 5, scope: null },
          { kind: "daily_scoped", percent: 5, scope: { model: { display_name: "Sonnet" } } },
          { kind: "weekly_scoped", percent: null, scope: { model: { display_name: "Haiku" } } },
        ],
      },
    })?.map((window) => [window.label, window.usedPercent]),
  ).toEqual([
    ["Session", 10],
    ["Weekly", 50],
    ["Fable", 80],
    ["Opus", 100],
  ]);
  expect(
    claudeWindows({ rate_limits_available: true, rate_limits: { model_scoped: {}, limits: "x" } }),
  ).toEqual([]);
});

test("Codex limits of single models are shown when Codex names them, never guessed", () => {
  const spark = {
    limitId: "codex_bengalfox",
    limitName: "GPT-5.3-Codex-Spark",
    individualLimit: { remainingPercent: 99, resetsAt: 1_784_500_000 },
    primary: { usedPercent: 0, windowDurationMins: 300 },
    secondary: { usedPercent: 90, windowDurationMins: 10080, resetsAt: 1_800_000_000 },
  };
  expect(
    codexWindows({
      rateLimits: spark,
      rateLimitsByLimitId: {
        codex_bengalfox: spark,
        codex: { secondary: { usedPercent: 42, windowDurationMins: 10080 } },
        // No name to show, and a window whose length Codex did not say.
        unnamed: { limitId: "unnamed", secondary: { usedPercent: 77, windowDurationMins: 10080 } },
        lengthless: { limitName: "Astra", primary: { usedPercent: 50 }, secondary: null },
        gone: null,
      },
    }),
  ).toEqual([
    { label: "Weekly", usedPercent: 42, minutes: 10080 },
    { label: "Session · GPT-5.3-Codex-Spark", usedPercent: 0, minutes: 300 },
    {
      label: "Weekly · GPT-5.3-Codex-Spark",
      usedPercent: 90,
      minutes: 10080,
      resetsAt: 1_800_000_000_000,
    },
  ]);
  // Without the list, a model's own snapshot is still not the account's allowance.
  expect(codexWindows({ rateLimits: spark })).toEqual([]);
});

test("nothing but labels, percentages, lengths and reset times leaves the readers", () => {
  const keys = (windows: object[] = []) => [...new Set(windows.flatMap(Object.keys))].sort();
  const allowed = ["label", "minutes", "resetsAt", "usedPercent"];
  expect(
    keys(
      claudeWindows({
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 1, resets_at: "2099-01-01T00:00:00Z" },
          model_scoped: [{ display_name: "Fable", utilization: 2, resets_at: null, email: "a@b.c" }],
        },
      }),
    ),
  ).toEqual(allowed);
  const read = codexWindows({
    rateLimitsByLimitId: {
      codex: { planType: "pro", primary: { usedPercent: 1, resetsAt: 1_800_000_000 } },
    },
  });
  expect(keys(read)).toEqual(allowed);
  expect(JSON.stringify(read)).not.toContain("pro");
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

test("Antigravity's limits keep the models it meters apart, and say what is missing", async () => {
  const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");
  const read = async (mode: string) => {
    const [found] = await readLimitsWith((provider) =>
      provider === "antigravity" ? [process.execPath, fake, provider, mode] : undefined,
    );
    return found;
  };
  expect(await read("limits")).toMatchObject({
    provider: "antigravity",
    windows: [
      { label: "Session", usedPercent: 25, minutes: 300, resetsAt: 1_900_000_000_000 },
      { label: "Weekly", usedPercent: 0, minutes: 10080 },
      { label: "Session · Claude and GPT", usedPercent: 60.5, minutes: 300 },
    ],
  });
  expect(await read("signed-out")).toMatchObject({ error: expect.stringMatching(/^Sign in with/) });
  expect(await read("outdated")).toMatchObject({ error: expect.stringMatching(/^Update Antigravity/) });
  expect(await read("broken")).toMatchObject({ error: expect.stringMatching(/did not report/) });
});

test("Codex's banked resets are read with the soonest expiry", async () => {
  const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");
  const read = await readLimitsWith((provider) =>
    provider === "codex" ? [process.execPath, fake, provider, "resets", "unused"] : undefined,
  );
  expect(read).toMatchObject([
    { windows: [{ label: "Session" }], resets: { count: 2, expiresAt: 1_800_000_000_000 } },
  ]);
  // The account's address is compared with those of other sources, and never handed on.
  expect(read[0]).toHaveProperty("person", personOf("codex", " person1@example.com"));
  expect(JSON.stringify(read)).not.toContain("example.com");
  expect(codexResets({ rateLimitResetCredits: { availableCount: 0, credits: [] } })).toEqual({
    count: 0,
  });
  expect(codexResets({})).toBeUndefined();
  expect(codexResets({ rateLimitResetCredits: null })).toBeUndefined();
});

test("a reset that got no answer is tried again under the same key, a new one under its own", async () => {
  const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");
  const folder = await mkdtemp(join(tmpdir(), "resets-"));
  const log = join(folder, "keys");
  let mode = "resets-lost";
  const claims = { codex: codexClaim, claude: codexClaim };
  const redeem = redeemer(() => [process.execPath, fake, "codex", mode, log], claims);
  try {
    const lost = redeem("codex");
    expect(redeem("codex")).rejects.toThrow("already being used");
    await expect(lost).rejects.toThrow("Codex did not confirm the reset.");
    mode = "resets";
    expect(await redeem("codex")).toBe("reset");
    expect(await redeem("codex")).toBe("reset");
    const keys = (await readFile(log, "utf8")).trim().split("\n");
    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  await expect(redeemer(() => undefined, claims)("codex")).rejects.toThrow("Codex is not installed.");
});
