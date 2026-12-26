import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { startHost } from "@w-code/server";
import type { ProviderLimits, UsageRecord } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { perDay } from "./usage";

setDefaultTimeout(30_000);
let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
const limits: ProviderLimits[] = [
  { provider: "codex", checkedAt: 1, windows: [{ label: "Weekly", usedPercent: 31.6 }] },
  { provider: "claude", account: "work", checkedAt: 1, error: "Sign in first." },
];
beforeEach(async () => {
  project = await fixture();
  host = startHost({
    root: project.root,
    database: project.database,
    assets: resolve(import.meta.dir, "../../../../examples/frontend"),
    remote: {
      profile: project.profile,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
    },
    limits: async () => limits,
    async run(_, emit) {
      emit({
        type: "usage",
        value: { input: 120, cachedInput: 100, output: 7, model: "claude-opus-5-6" },
      });
      emit({ type: "text", value: "Done." });
    },
  });
});
afterEach(async () => {
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
async function cli(...args: string[]) {
  const child = Bun.spawn(
    [process.execPath, join(import.meta.dir, "main.ts"), ...args, "--profile", project.profile],
    { cwd: project.root, stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const [out, error] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code: await child.exited, out: out.trim(), error: error.trim() };
}

test("a script reads what is left and what was used", async () => {
  expect((await cli("usage", "limits")).out).toBe("codex  Weekly  68% left\nwork  Sign in first.");
  expect(JSON.parse((await cli("usage", "limits", "--json")).out)).toEqual(limits);

  expect((await cli("usage", "tokens")).out).toBe("No usage on these days.");
  await cli("thread", "start", ".", "Go", "--provider", "claude", "--wait");
  expect((await cli("usage", "tokens")).out).toEndWith("claude-opus-5-6  120 in (100 cached)  7 out");
  expect((await cli("usage", "tokens", "--until", "2020-02-29")).out).toBe("No usage on these days.");
  expect(await cli("usage", "tokens", "--since", "2026-02-30")).toMatchObject({
    code: 1,
    error: expect.stringContaining("--since takes a date"),
  });
});

test("tokens add up per day and model, and both days given count", () => {
  const at = (day: number, hour: number) => new Date(2026, 8, day, hour).getTime();
  const used = (time: number, model: string, input: number) =>
    ({ provider: "claude", model, time, input, output: 1 }) as UsageRecord;
  const records = [
    used(at(3, 0), "opus", 1),
    used(at(2, 23), "opus", 2),
    used(at(1, 0), "opus", 4),
    used(at(1, 23), "opus", 8),
    used(at(1, 5), "haiku", 16),
    used(at(4, 0), "opus", 32),
  ];
  expect(
    perDay(records, "2026-09-01", "2026-09-03").map(({ day, model, input }) => [day, model, input]),
  ).toEqual([
    ["2026-09-01", "haiku", 16],
    ["2026-09-01", "opus", 12],
    ["2026-09-02", "opus", 2],
    ["2026-09-03", "opus", 1],
  ]);
});
