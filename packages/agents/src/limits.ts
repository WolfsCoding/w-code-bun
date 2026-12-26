import { Context, Effect, Layer, Stream } from "effect";
import { tmpdir } from "node:os";
import type { AccountRef } from "./accounts";
import { antigravityLimitsEffect } from "./antigravityLimits";
import { claudeAccount, SettledError } from "./claudeResets";
import { commandLine, envOf, toLaunch, type Launch } from "./launch";
import { AgentCli, agentCliLayer } from "./process";
import { providerNames as names, type Provider } from "./providers";

/** The providers whose CLIs say what is left of the account's allowance. */
export const limitProviders = ["codex", "claude", "antigravity"] as const satisfies readonly Provider[];
export type LimitProvider = (typeof limitProviders)[number];
export const isLimitProvider = (value: unknown): value is LimitProvider =>
  limitProviders.includes(value as LimitProvider);
type How = string[] | Launch;

export type UsageWindow = {
  label: string;
  usedPercent: number;
  minutes?: number;
  resetsAt?: number;
};
/** One kind of banked reset, where they differ in what they refill. */
export type ResetOption = {
  id: string;
  label: string;
  description: string;
  count: number;
  expiresAt?: number;
};
/** Resets the account has banked. Without `options` each one clears all current windows. */
export type ResetCredits = { count: number; expiresAt?: number; options?: ResetOption[] };
export type ResetOutcome = "reset" | "nothingToReset" | "noCredit" | "alreadyRedeemed";
/**
 * What a provider's CLI says about the signed-in account's allowance: window labels, which may
 * name a model, percentages, lengths, reset times and banked resets. Never a token, an account
 * or a plan. `person` only tells whether two reports are of the same sign-in. Without `resets` the
 * CLI offers none that can be used from here. "unread" ones may exist, but the provider did not
 * answer.
 */
export type ProviderLimits = AccountRef & { checkedAt: number } & (
    { windows: UsageWindow[]; person?: string; resets?: ResetCredits | "unread" } | { error: string }
  );
/** A hash of the address someone signed in with, so that the address itself stays here. */
export function personOf(provider: LimitProvider, email: unknown) {
  const address = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!address) return;
  return new Bun.CryptoHasher("sha256")
    .update(provider + "\n" + address)
    .digest("hex")
    .slice(0, 16);
}

const HOUR = 60;
const WEEK = 7 * 24 * HOUR;
const MONTH = 30 * 24 * HOUR;
// A window of one model carries the model's name, as in "Weekly · Spark".
const label = (minutes: number, model?: string) =>
  (minutes >= MONTH
    ? "Monthly"
    : minutes >= WEEK
      ? "Weekly"
      : minutes === 5 * HOUR
        ? "Session"
        : Math.round(minutes / HOUR) + "-hour") + (model ? " · " + model : "");
const percent = (value: number) => Math.min(100, Math.max(0, value));
const name = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, 40) : "");
const records = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    : [];
// A window listed twice keeps its first reading.
const distinct = (windows: UsageWindow[]) =>
  windows.filter((window, at) => windows.findIndex((other) => other.label === window.label) === at);

type CodexWindow = {
  usedPercent?: unknown;
  windowDurationMins?: unknown;
  resetsAt?: unknown;
} | null;
type CodexSnapshot = {
  limitId?: string | null;
  limitName?: unknown;
  planType?: string | null;
  primary?: CodexWindow;
  secondary?: CodexWindow;
};
// Codex names its windows by position. Without a duration, the account's own windows are a
// 5-hour and a weekly one on paid plans and a monthly one on the free plans. The length of
// another limit's window is not known, so that window is left out.
function snapshotWindows(snapshot: CodexSnapshot, model?: string) {
  const monthly = snapshot.planType === "free" || snapshot.planType === "go";
  const windows: UsageWindow[] = [];
  for (const [window, fallback] of [
    [snapshot.primary, monthly ? MONTH : 5 * HOUR],
    [snapshot.secondary, WEEK],
  ] as const) {
    if (!window || typeof window.usedPercent !== "number" || !Number.isFinite(window.usedPercent))
      continue;
    const minutes =
      typeof window.windowDurationMins === "number" && window.windowDurationMins > 0
        ? window.windowDurationMins
        : model
          ? undefined
          : fallback;
    if (minutes === undefined) continue;
    windows.push({
      label: label(minutes, model),
      usedPercent: percent(window.usedPercent),
      minutes,
      ...(typeof window.resetsAt === "number" && window.resetsAt > 0
        ? { resetsAt: window.resetsAt * 1000 }
        : {}),
    });
  }
  return windows;
}
/** The account's allowance, then the limits of single models that Codex gives a name. */
export function codexWindows(result: {
  rateLimits?: CodexSnapshot | null;
  rateLimitsByLimitId?: Record<string, CodexSnapshot | null | undefined> | null;
}): UsageWindow[] {
  const byId = result.rateLimitsByLimitId ?? {};
  const account = byId.codex ?? result.rateLimits;
  // A limit of one model is not the account's allowance.
  const windows =
    account && (!account.limitId || account.limitId === "codex") ? snapshotWindows(account) : [];
  for (const [id, snapshot] of Object.entries(byId)) {
    const model = name(snapshot?.limitName);
    if (id !== "codex" && snapshot && model) windows.push(...snapshotWindows(snapshot, model));
  }
  return distinct(windows);
}

export function codexResets(result: { rateLimitResetCredits?: unknown }): ResetCredits | undefined {
  const [summary] = records([result.rateLimitResetCredits]);
  const count = summary?.availableCount;
  if (typeof count !== "number" || !Number.isFinite(count)) return;
  const expiries = records(summary.credits).flatMap(({ status, expiresAt }) =>
    status === "available" && typeof expiresAt === "number" ? [expiresAt * 1000] : [],
  );
  return {
    count: Math.max(0, Math.floor(count)),
    ...(expiries.length ? { expiresAt: Math.min(...expiries) } : {}),
  };
}

type ClaudeWindow = { utilization?: unknown; resets_at?: unknown } | null;
/** Undefined when the account has no rate limits to report, as with an API key. */
export function claudeWindows(response: {
  rate_limits_available?: boolean;
  rate_limits?: {
    five_hour?: ClaudeWindow;
    seven_day?: ClaudeWindow;
    model_scoped?: unknown;
    limits?: unknown;
  } | null;
}): UsageWindow[] | undefined {
  const limits = response.rate_limits;
  if (!response.rate_limits_available || !limits) return;
  const windows: UsageWindow[] = [];
  const add = (minutes: number, used: unknown, resets: unknown, model?: string) => {
    if (typeof used !== "number" || !Number.isFinite(used)) return;
    const resetsAt = typeof resets === "string" ? Date.parse(resets) : NaN;
    windows.push({
      label: model ?? label(minutes),
      usedPercent: percent(used),
      minutes,
      ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
    });
  };
  add(5 * HOUR, limits.five_hour?.utilization, limits.five_hour?.resets_at);
  add(WEEK, limits.seven_day?.utilization, limits.seven_day?.resets_at);
  // The weekly windows of single models. The CLI lists them as `model_scoped`, and the usage
  // endpoint behind it as `limits` of the kind `weekly_scoped`. Other kinds are not windows
  // this reader knows.
  for (const entry of records(limits.model_scoped)) {
    const model = name(entry.display_name);
    if (model) add(WEEK, entry.utilization, entry.resets_at, model);
  }
  for (const entry of records(limits.limits)) {
    const [scope] = records([entry.scope]);
    const [scoped] = records([scope?.model]);
    const model = entry.kind === "weekly_scoped" ? name(scoped?.display_name) : "";
    if (model) add(WEEK, entry.percent, entry.resets_at, model);
  }
  return distinct(windows);
}

type Frame = Record<string, unknown>;
// Starts the CLI, writes requests and hands every JSON line to `read` until it returns a value.
function ask<T>(
  how: How,
  args: string[],
  signal: AbortSignal | undefined,
  first: Frame,
  read: (frame: Frame, send: (frame: Frame) => void) => T | undefined,
) {
  const readAnswer = Effect.gen(function* () {
    const launch = toLaunch(how);
    const process = yield* AgentCli;
    const cli = yield* process.open(commandLine(launch, args), {
      cwd: tmpdir(),
      env: launch.env,
      signal: signal ?? (yield* Effect.abortSignal),
    });
    const send = (frame: Frame) => cli.write(JSON.stringify(frame) + "\n");
    yield* send(first);
    let answer: T | undefined;
    yield* Stream.runForEachWhile(cli.frames, (frame) =>
      Effect.gen(function* () {
        const replies: Frame[] = [];
        answer = yield* Effect.try({
          try: () => read(frame as Frame, (reply) => replies.push(reply)),
          catch: (cause) => (cause instanceof Error ? cause : Error(String(cause))),
        });
        for (const reply of replies) yield* send(reply);
        return answer === undefined;
      }),
    );
    if (answer === undefined) return yield* Effect.fail(Error("No answer"));
    return answer as T;
  });
  return readAnswer.pipe(Effect.timeout(20000), Effect.scoped);
}

// `codex app-server` speaks JSON-RPC. These requests ask the backend and run no model.
function askCodex(
  executable: How,
  signal: AbortSignal | undefined,
  request: Frame,
  /** Gets the signed-in account, if the CLI names it before it answers the request. */
  account?: (result: Frame) => void,
) {
  const hello = {
    id: 1,
    method: "initialize",
    params: { clientInfo: { name: "w-code-bun", title: "W Code Bun", version: "0" } },
  };
  return ask(executable, ["app-server"], signal, hello, (frame, send) => {
    if (frame.id === 1) {
      send({ method: "initialized" });
      if (account) send({ id: 3, method: "account/read", params: {} });
      send({ id: 2, ...request });
    } else if (frame.id === 3) {
      const [result] = records([frame.result]);
      if (result) account?.(result);
    } else if (frame.id === 2) {
      if (!frame.result || typeof frame.result !== "object") throw Error("No result");
      return frame.result as Frame;
    }
  });
}
/** An error here is shown as it is. One that is thrown is not. */
type Reading = { windows: UsageWindow[]; person?: string; resets?: ResetCredits } | { error: string };
const codexLimits = Effect.fn("UsageLimits.codex")(function* (executable: How, signal?: AbortSignal) {
  let person: string | undefined;
  const request = { method: "account/rateLimits/read" };
  const result = yield* askCodex(executable, signal, request, ({ account }) => {
    person = personOf("codex", records([account])[0]?.email);
  });
  const resets = codexResets(result);
  return { windows: codexWindows(result), ...(person && { person }), ...(resets && { resets }) };
});

type Claim = (
  executable: How,
  credit: string | undefined,
  key: string,
  signal?: AbortSignal,
) => Promise<ResetOutcome>;
export const codexClaim: Claim = async (executable, _, key, signal) => {
  const request = askCodex(executable, signal, {
    method: "account/rateLimitResetCredit/consume",
    params: { idempotencyKey: key },
  });
  const { outcome } = await Effect.runPromise(request.pipe(Effect.provide(agentCliLayer)), { signal });
  switch (outcome) {
    case "reset":
    case "nothingToReset":
    case "noCredit":
    case "alreadyRedeemed":
      return outcome;
  }
  throw Error("Unknown outcome");
};

/**
 * Uses one of an account's banked resets, which cannot be undone. A try that got no answer may
 * have gone through, so the next one repeats its key and cannot spend a second credit.
 */
export function redeemer(
  find: (provider: LimitProvider) => How | undefined,
  claims: Partial<Record<LimitProvider, Claim>>,
) {
  const keys = new Map<string, string>();
  let busy = false;
  return async (
    provider: LimitProvider,
    credit?: string,
    signal?: AbortSignal,
  ): Promise<ResetOutcome> => {
    const redeem = claims[provider];
    if (!redeem) throw Error(names[provider] + " has no resets to use.");
    if (busy) throw Error("A reset is already being used.");
    const executable = find(provider);
    if (!executable) throw Error(names[provider] + " is not installed.");
    busy = true;
    const claim = provider + " " + (credit ?? "");
    const key = keys.get(claim) ?? crypto.randomUUID();
    keys.set(claim, key);
    try {
      const outcome = await redeem(executable, credit, key, signal);
      keys.delete(claim);
      return outcome;
    } catch (error) {
      if (error instanceof SettledError) {
        keys.delete(claim);
        throw error;
      }
      throw Error(
        names[provider] +
          " did not confirm the reset. Refresh to check your limits before trying again.",
      );
    } finally {
      busy = false;
    }
  };
}

// The control request the Claude CLI answers for its own /usage. No message is sent, and
// restricted as in a turn, the CLI runs none of the user's hooks.
function claudeLimits(executable: How, signal?: AbortSignal) {
  return ask(
    executable,
    [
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
      return { windows: claudeWindows(outer.response) ?? [] };
    },
  );
}

function readProviders(
  find: (provider: LimitProvider) => How | undefined,
  signal?: AbortSignal,
  claudeResets?: (executable: How, signal?: AbortSignal) => Promise<ResetCredits | undefined>,
): Effect.Effect<ProviderLimits[], never, AgentCli> {
  const readers: Record<
    LimitProvider,
    (how: How, signal?: AbortSignal) => Effect.Effect<Reading, Error, AgentCli>
  > = {
    codex: codexLimits,
    claude: claudeLimits,
    antigravity: antigravityLimitsEffect,
  };
  const stopped =
    signal &&
    Effect.callback<never, Error>((resume) => {
      const abort = () => resume(Effect.fail(Error("Aborted")));
      if (signal.aborted) return abort();
      signal.addEventListener("abort", abort, { once: true });
      return Effect.sync(() => signal.removeEventListener("abort", abort));
    });
  const found = limitProviders.flatMap((provider) => {
    const executable = find(provider);
    return executable ? [{ provider, executable }] : [];
  });
  return Effect.forEach(
    found,
    ({ provider, executable }) =>
      Effect.gen(function* () {
        const probe = readers[provider](executable, signal);
        const reading = yield* (stopped ? Effect.raceFirst(stopped, probe) : probe).pipe(
          Effect.catch(() => Effect.succeed(undefined)),
        );
        const checkedAt = Date.now();
        if (!reading)
          return {
            provider,
            checkedAt,
            error: names[provider] + " did not report its limits. Check that the CLI is signed in.",
          };
        if ("error" in reading) return { provider, checkedAt, error: reading.error };
        if (!reading.windows.length)
          return { provider, checkedAt, error: "This account has no usage windows to report." };
        // After the CLI, which renews an expired sign-in.
        const resets =
          provider === "claude" && claudeResets
            ? yield* Effect.tryPromise((interrupted) =>
                claudeResets(executable, signal ? AbortSignal.any([signal, interrupted]) : interrupted),
              ).pipe(
                Effect.catch(({ cause }) =>
                  Effect.succeed(cause instanceof SettledError ? undefined : ("unread" as const)),
                ),
              )
            : undefined;
        return { provider, checkedAt, ...reading, ...(resets && { resets }) };
      }),
    { concurrency: "unbounded" },
  );
}

export class UsageLimits extends Context.Service<
  UsageLimits,
  {
    read: (...args: Parameters<typeof readProviders>) => Effect.Effect<ProviderLimits[]>;
  }
>()("w-code/UsageLimits") {}
export const usageLimitsFromCli = Layer.effect(
  UsageLimits,
  Effect.map(AgentCli, (cli) => ({
    read: (...args: Parameters<typeof readProviders>) =>
      Effect.provideService(readProviders(...args), AgentCli, cli),
  })),
);
export const usageLimitsLayer = usageLimitsFromCli.pipe(Layer.provide(agentCliLayer));
export function readLimitsWith(...args: Parameters<typeof readProviders>) {
  return Effect.runPromise(readProviders(...args).pipe(Effect.provide(agentCliLayer)));
}

/** Shares a read in flight and keeps its answer for `ttl` ms, unless a fresh one is asked for. */
export function cachedLimits<Limits>(read: () => Promise<Limits[]>, ttl: number, now = Date.now) {
  let pending: Promise<Limits[]> | undefined;
  let last: { at: number; list: Limits[] } | undefined;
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

/** One account whose CLI can be asked for its allowance. */
export type LimitAccount = { provider: LimitProvider; account?: string; launch: Launch };
/** What stays known of an account between two reads or claims, until its folder changes. */
type Desk = {
  launch: Launch;
  claude: ReturnType<typeof claudeAccount>;
  redeem: ReturnType<typeof redeemer>;
};
const desks = new Map<string, Desk>();
function deskOf({ provider, account, launch }: LimitAccount) {
  const folder = envOf(launch).CLAUDE_CONFIG_DIR?.trim() || undefined;
  const key = JSON.stringify([provider, account, folder]);
  let desk = desks.get(key);
  if (!desk) {
    const claude = claudeAccount(folder);
    const claims = { codex: codexClaim, claude: claude.claim };
    desks.set(key, (desk = { launch, claude, redeem: redeemer(() => desks.get(key)?.launch, claims) }));
  }
  desk.launch = launch;
  return desk;
}

export async function readLimits(accounts: LimitAccount[], signal?: AbortSignal) {
  const read = await Effect.runPromise(
    Effect.flatMap(UsageLimits, (limits) =>
      Effect.forEach(
        accounts,
        (item) =>
          Effect.gen(function* () {
            const { provider, account, launch } = item;
            const find = (asked: Provider) => (asked === provider ? launch : undefined);
            const { claude } = deskOf(item);
            const found = yield* limits.read(find, signal, claude.resets);
            const person =
              provider === "claude"
                ? personOf(provider, yield* Effect.promise(() => claude.email()))
                : undefined;
            return found.map((report) => ({
              ...report,
              ...(person && "windows" in report && { person }),
              ...(account !== undefined && { account }),
            }));
          }),
        { concurrency: "unbounded" },
      ),
    ).pipe(Effect.provide(usageLimitsLayer)),
  );
  return read.flat();
}
export const redeemReset = (account: LimitAccount, credit?: string, signal?: AbortSignal) =>
  deskOf(account).redeem(account.provider, credit, signal);
