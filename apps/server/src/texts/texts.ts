import { Context, Effect, Layer, Semaphore } from "effect";
import type { Launch, TokenUsage } from "@w-code/agents";
import { accountId, type AccountRef } from "@w-code/agents/accounts";
import { isProvider, providerNames } from "@w-code/agents/providers";
import { TextError, type generateText } from "@w-code/agents/textGeneration";
import {
  isTextApi,
  isTextProvider,
  textModels,
  type Preferences,
  type TextProvider,
} from "@w-code/preferences";
import type { UsageRecord } from "@w-code/contracts";
import type { textApis } from "./textApis";

export type TextKind = NonNullable<UsageRecord["kind"]>;
type Settings = Pick<Preferences, "textProvider" | "codexTextModel" | "claudeTextModel" | "textAccount" | "textEffort"> & Partial<Pick<Preferences, "providerOverrides">>;

export function writerSettings(settings: Preferences): Preferences {
  const choice = settings.sourceControlModel;
  if (!choice) return settings;
  if (isTextApi(choice)) return { ...settings, textProvider: choice };
  const { provider, account, model, effort } = choice;
  if (provider !== "codex" && provider !== "claude") return settings;
  const key = provider === "codex" ? "codexTextModel" : "claudeTextModel";
  return {
    ...settings,
    textProvider: provider,
    textAccount: account ?? "",
    textEffort: effort,
    [key]: model || settings[key],
  };
}
/** Names the account the thread uses. Settings can name another provider. */
type Job<Key extends string> = AccountRef & {
  kind: TextKind;
  thread: string;
  settings: Settings;
  /** Reads what is sent. A call can be cancelled while it does. */
  prompt: () => string | Promise<string>;
  keys: readonly Key[];
  schemas?: Partial<Record<Key, object>>;
  /** What the text is about, where a thread can have several of its kind in the making. */
  about?: string;
};
const timeouts: Record<TextKind, number> = {
  title: 45_000,
  suggestion: 45_000,
  // The thread waits for it, and has a name to fall back on.
  branch: 15_000,
  commit: 180_000,
  pull: 180_000,
  guide: 600_000,
};
type Spent = { kind: TextKind; thread: string; provider: TextProvider; model: string };

/** The one-shot model calls of this host. They never touch a thread's session or its turns. */
function makeWriter(
  generate: typeof generateText,
  spent: (call: Spent, usage: TokenUsage) => void,
  launch?: (account: AccountRef, override?: boolean) => Promise<Launch>,
  apis?: Pick<ReturnType<typeof textApis>, "has" | "write">,
) {
  const running = new Map<string, AbortController>();
  const titles = Semaphore.makeUnsafe(3);
  function cancel(kind: TextKind, about: string) {
    const key = kind + ":" + about;
    const call = running.get(key);
    if (!call) return false;
    running.delete(key);
    call.abort();
    return true;
  }
  const attempt = <A>(work: () => A | Promise<A>) =>
    Effect.tryPromise({
      try: async () => work(),
      catch: (cause) => (cause instanceof Error ? cause : Error(String(cause))),
    });

  function write<Key extends string>(request: Job<Key>) {
    return Effect.gen(function* () {
      const { kind, thread, about = thread, settings, prompt, keys, schemas, ...job } = request;
      if (typeof thread !== "string" || !isProvider(job.provider))
        return yield* Effect.fail(new TextError("Unknown thread"));
      const { textProvider: chosen } = settings;
      const what = { keys, schemas, timeout: timeouts[kind] };
      const api = kind !== "guide" && isTextApi(chosen) && apis?.has(chosen) ? chosen : undefined;
      const useThread = chosen === "thread" || isTextApi(chosen);
      const fallback = kind === "guide" && useThread && !isTextProvider(job.provider);
      const own = useThread && !fallback;
      const provider = fallback
        ? settings.providerOverrides?.codex === false
          ? "claude"
          : "codex"
        : useThread
          ? job.provider
          : chosen;
      if (!api && !isTextProvider(provider))
        return (
          yield *
          Effect.fail(
            new TextError(
              `${providerNames[provider]} can't write this. Choose Codex or Claude Code under Settings → Threads.`,
            ),
          )
        );

      // Register before the first suspension. A newer request may cancel even a pending prompt.
      cancel(kind, about);
      const key = kind + ":" + about;
      const stop = new AbortController();
      const { signal } = stop;
      running.set(key, stop);
      const cancelled = Effect.callback<never, Error>((resume) => {
        const abort = () => resume(Effect.fail(signal.reason));
        if (signal.aborted) return abort();
        signal.addEventListener("abort", abort, { once: true });
        return Effect.sync(() => signal.removeEventListener("abort", abort));
      });
      const work = Effect.gen(function* () {
        if (api && apis) {
          const text = yield* attempt(prompt);
          return yield* attempt(() => apis.write(api, { ...what, prompt: text, signal }));
        }
        if (!isTextProvider(provider)) return yield* Effect.fail(new TextError("Unknown provider"));
        const model =
          settings[provider === "codex" ? "codexTextModel" : "claudeTextModel"] || textModels[provider];
        const ref = {
          provider,
          account: fallback ? undefined : own ? job.account : settings.textAccount || undefined,
        };
        const how = yield* attempt(() => launch?.(ref, settings.providerOverrides?.[accountId(ref)]));
        const text = yield* attempt(prompt);
        return yield* attempt(() =>
          generate(
            {
              ...what,
              provider,
              model,
              effort: settings.textEffort || undefined,
              prompt: text,
              signal,
              spent: (usage) => spent({ kind, thread, provider, model: usage.model ?? model }, usage),
            },
            how,
          ),
        );
      });
      return yield* Effect.raceFirst(kind === "title" ? titles.withPermit(work) : work, cancelled).pipe(
        Effect.onInterrupt(() => Effect.sync(() => stop.abort())),
        Effect.ensuring(
          Effect.sync(() => {
            if (running.get(key) === stop) running.delete(key);
          }),
        ),
      );
    });
  }
  return {
    write,
    cancel,
    close() {
      for (const call of running.values()) call.abort();
      running.clear();
    },
  };
}

export class TextWriter extends Context.Service<TextWriter, ReturnType<typeof makeWriter>>()(
  "w-code/TextWriter",
) {}
export const textWriterLayer = (...args: Parameters<typeof makeWriter>) =>
  Layer.effect(
    TextWriter,
    Effect.acquireRelease(
      Effect.sync(() => makeWriter(...args)),
      (writer) => Effect.sync(writer.close),
    ),
  );

export function textWriter(...args: Parameters<typeof makeWriter>) {
  const writer = makeWriter(...args);
  return {
    ...writer,
    write: <Key extends string>(request: Job<Key>) => Effect.runPromise(writer.write(request)),
  };
}
