import type { Launch, TokenUsage } from "@w-code/agents";
import type { AccountRef } from "@w-code/agents/accounts";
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
type Settings = Pick<Preferences, "textProvider" | "codexTextModel" | "claudeTextModel">;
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
export function textWriter(
  generate: typeof generateText,
  spent: (call: Spent, usage: TokenUsage) => void,
  launch?: (account: AccountRef) => Promise<Launch>,
  apis?: Pick<ReturnType<typeof textApis>, "has" | "write">,
) {
  const running = new Map<string, AbortController>();
  function cancel(kind: TextKind, about: string) {
    const key = kind + ":" + about;
    const call = running.get(key);
    call?.abort();
    return running.delete(key);
  }
  /** One text of a kind is in the making. The latest request wins. */
  async function once<T>(kind: TextKind, about: string, task: (signal: AbortSignal) => Promise<T>) {
    cancel(kind, about);
    const stop = new AbortController();
    const key = kind + ":" + about;
    running.set(key, stop);
    try {
      return await task(stop.signal);
    } finally {
      if (running.get(key) === stop) running.delete(key);
    }
  }
  return {
    async write<Key extends string>(request: Job<Key>) {
      const { kind, thread, about = thread, settings, prompt, keys, schemas, ...job } = request;
      if (typeof thread !== "string" || !isProvider(job.provider)) throw new TextError("Unknown thread");
      const { textProvider: chosen } = settings;
      const what = { keys, schemas, timeout: timeouts[kind] };
      // A review guide needs an agent, and a generator that was removed leaves the thread's provider.
      if (kind !== "guide" && isTextApi(chosen) && apis?.has(chosen))
        return once(kind, about, async (signal) => {
          const text = await prompt();
          signal.throwIfAborted();
          return apis.write(chosen, { ...what, prompt: text, signal });
        });
      const own = chosen === "thread" || isTextApi(chosen);
      const provider = own ? job.provider : chosen;
      // Another provider would get the text without the user having chosen it.
      if (!isTextProvider(provider))
        throw new TextError(
          `${providerNames[provider]} can't write this. Choose Codex or Claude Code under Settings → Threads.`,
        );
      const model =
        settings[provider === "codex" ? "codexTextModel" : "claudeTextModel"] || textModels[provider];
      return once(kind, about, async (signal) => {
        const how = await launch?.({ provider, account: own ? job.account : undefined });
        const text = await prompt();
        signal.throwIfAborted();
        return generate(
          {
            ...{ ...what, provider, model, prompt: text, signal },
            spent: (usage) => spent({ kind, thread, provider, model: usage.model ?? model }, usage),
          },
          how,
        );
      });
    },
    cancel,
    close() {
      for (const call of running.values()) call.abort();
      running.clear();
    },
  };
}
