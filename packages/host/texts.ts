import type { TokenUsage } from "../agents";
import { TextError, type generateText } from "../agents/textGeneration";
import { textModels, type Preferences } from "../preferences";
import type { Provider, UsageRecord } from "../protocol";

export type TextKind = NonNullable<UsageRecord["kind"]>;
type Settings = Pick<Preferences, "textProvider" | "codexTextModel" | "claudeTextModel">;
type Job<Key extends string> = {
  kind: TextKind;
  thread: string;
  /** The provider the thread uses. Settings can name another one. */
  provider: Provider;
  settings: Settings;
  /** Reads what is sent. A call can be cancelled while it does. */
  prompt: () => string | Promise<string>;
  keys: readonly Key[];
};
type Spent = { kind: TextKind; thread: string; provider: Provider; model: string };

/** The one-shot model calls of this host. They never touch a thread's session or its turns. */
export function textWriter(
  generate: typeof generateText,
  spent: (call: Spent, usage: TokenUsage) => void,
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
      if (typeof thread !== "string" || !["codex", "claude"].includes(job.provider))
        throw new TextError("Unknown thread");
      const provider = settings.textProvider === "thread" ? job.provider : settings.textProvider;
      const model =
        settings[provider === "codex" ? "codexTextModel" : "claudeTextModel"] || textModels[provider];
      // A thread has one text of a kind in the making. The latest request wins.
      cancel(kind, thread);
      const stop = new AbortController();
      const key = kind + ":" + thread;
      running.set(key, stop);
      try {
        const text = await prompt();
        stop.signal.throwIfAborted();
        return await generate({
          provider,
          model,
          prompt: text,
          keys,
          timeout: kind === "title" ? 45_000 : 180_000,
          signal: stop.signal,
          spent: (usage) => spent({ kind, thread, provider, model: usage.model ?? model }, usage),
        });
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
