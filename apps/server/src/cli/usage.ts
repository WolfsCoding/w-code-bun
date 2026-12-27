import type { ParseArgsConfig } from "node:util";
import { accountId } from "@w-code/agents/accounts";
import type { ProviderLimits, UsageRecord } from "@w-code/contracts";
import { Effect } from "effect";
import { CliError, attempt } from "./lifecycle";
import { HostControl } from "@w-code/remote/control";

export const usageHelp = `
  w-code usage limits              Show what your accounts have left and when it resets
  w-code usage tokens              Show today's tokens by model`;
export const usageOptionsHelp = `  --since <date>, --until <date>   usage tokens: other days, such as 2026-12-01`;
export const usageOptions = {
  since: { type: "string" },
  until: { type: "string" },
} as const satisfies ParseArgsConfig["options"];

const dayOf = (time: number) => {
  const date = new Date(time);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};
type DayUsage = {
  day: string;
  provider: string;
  model: string;
  input: number;
  cachedInput: number;
  output: number;
};
/** Adds up the tokens of each day and model, the first day first. Both days given count. */
export function perDay(records: UsageRecord[], since: string, until: string): DayUsage[] {
  const rows = new Map<string, DayUsage>();
  for (const { time, provider, model, input, cachedInput = 0, output } of records) {
    const day = dayOf(time);
    if (day < since || day > until) continue;
    const key = [day, provider, model].join("\n");
    const row = rows.get(key) ?? { day, provider, model, input: 0, cachedInput: 0, output: 0 };
    row.input += input;
    row.cachedInput += cachedInput;
    row.output += output;
    rows.set(key, row);
  }
  return [...rows].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row);
}
function day(option: string, value: string | undefined) {
  if (value === undefined) return dayOf(Date.now());
  const time = Date.parse(value + "T12:00");
  if (Number.isNaN(time) || dayOf(time) !== value)
    throw Error(`${option} takes a date such as ${dayOf(Date.now())}.`);
  return value;
}
const limitLines = (account: ProviderLimits) => {
  const id = accountId(account);
  if ("error" in account) return [`${id}  ${account.error}`];
  return account.windows.map(({ label, usedPercent, resetsAt }) => {
    const resets = resetsAt ? "  resets " + new Date(resetsAt).toLocaleString("en-US") : "";
    return `${id}  ${label}  ${Math.round(100 - usedPercent)}% left${resets}`;
  });
};

type UsageValues = { since?: string; until?: string; json?: boolean };
export function usageCommand(profile: string, args: string[], values: UsageValues) {
  return Effect.runPromise(usageEffect(args, values).pipe(Effect.provide(HostControl.layer(profile))));
}
export const usageEffect = Effect.fn("Cli.usage")(function* (
  [name]: string[],
  { since, until, json }: UsageValues,
) {
  const control = yield* HostControl;
  const print = (value: unknown, lines: string[], none: string) =>
    console.log(json ? JSON.stringify(value) : lines.join("\n") || none);
  if (name === "limits") {
    const limits = yield* control("usageLimits");
    return print(limits, limits.flatMap(limitLines), "No account says what it has left.");
  }
  if (name !== "tokens")
    return yield* Effect.fail(new CliError({ message: "Use: w-code usage limits|tokens" }));
  const last = yield* attempt(() => day("--until", until));
  const rows = perDay(
    yield* control("usage"),
    yield* attempt(() => day("--since", since ?? until)),
    last,
  );
  const lines = rows.map(
    ({ day, provider, model, input, cachedInput, output }) =>
      `${day}  ${model || provider}  ${input} in (${cachedInput} cached)  ${output} out`,
  );
  return print(rows, lines, "No usage on these days.");
});
