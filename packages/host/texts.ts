import type { Launch, TokenUsage } from "../agents";
import type { AccountRef } from "../agents/accounts";
import { isProvider, providerNames } from "../agents/providers";
import { TextError, type generateText } from "../agents/textGeneration";
import { isTextProvider, textModels, type Preferences, type TextProvider } from "../preferences";

export type TextKind = "title" | "commit" | "suggestion";
type Settings = Pick<Preferences, "textProvider" | "codexTextModel" | "claudeTextModel">;
/** Names the account the thread uses. Settings can name another provider. */
type Job<Key extends string> = AccountRef & {
  kind: TextKind;
  thread: string;
  settings: Settings;
  /** Reads what is sent. A call can be cancelled while it does. */
  prompt: () => string | Promise<string>;
  keys: readonly Key[];
};
type Spent = { kind: TextKind; thread: string; provider: TextProvider; model: string };

/** The one-shot model calls of this host. They never touch a thread's session or its turns. */
export function textWriter(
  generate: typeof generateText,
  spent: (call: Spent, usage: TokenUsage) => void,
  launch?: (account: AccountRef) => Promise<Launch>,
) {
  const running = new Map<string, AbortController>();
  function cancel(kind: TextKind, thread: string) {
    const key = kind + ":" + thread;
    const call = running.get(key);
    call?.abort();
    return running.delete(key);
  }
  return {
    async write<Key extends string>({ kind, thread, settings, prompt, keys, ...job }: Job<Key>) {
      if (typeof thread !== "string" || !isProvider(job.provider)) throw new TextError("Unknown thread");
      const own = settings.textProvider === "thread";
      const provider = settings.textProvider === "thread" ? job.provider : settings.textProvider;
      // Another provider would get the text without the user having chosen it.
      if (!isTextProvider(provider))
        throw new TextError(
          `${providerNames[provider]} can't write this. Choose Codex or Claude Code under Settings → Threads.`,
        );
      const model =
        settings[provider === "codex" ? "codexTextModel" : "claudeTextModel"] || textModels[provider];
      // A thread has one text of each kind in the making. The latest request wins.
      cancel(kind, thread);
      const stop = new AbortController();
      const key = kind + ":" + thread;
      running.set(key, stop);
      try {
        const how = await launch?.({ provider, account: own ? job.account : undefined });
        const text = await prompt();
        stop.signal.throwIfAborted();
        return await generate(
          {
            provider,
            model,
            prompt: text,
            keys,
            timeout: kind === "commit" ? 180_000 : 45_000,
            signal: stop.signal,
            spent: (usage) => spent({ kind, thread, provider, model: usage.model ?? model }, usage),
          },
          how,
        );
      } finally {
        if (running.get(key) === stop) running.delete(key);
      }
    },
    cancel,
    close() {
      for (const call of running.values()) call.abort();
      running.clear();
    },
  };
}
