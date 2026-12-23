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
  schemas?: Partial<Record<Key, object>>;
  /** What the text is about, where a thread can have several of its kind in the making. */
  about?: string;
};
type Spent = { kind: TextKind; thread: string; provider: Provider; model: string };

/** The one-shot model calls of this host. They never touch a thread's session or its turns. */
export function textWriter(
  generate: typeof generateText,
  spent: (call: Spent, usage: TokenUsage) => void,
) {
  const running = new Map<string, AbortController>();
  function cancel(kind: TextKind, about: string) {
    const key = kind + ":" + about;
    const call = running.get(key);
    call?.abort();
    return running.delete(key);
  }
  return {
    async write<Key extends string>(request: Job<Key>) {
      const { kind, thread, about = thread, settings, prompt, keys, schemas, ...job } = request;
      if (typeof thread !== "string" || !["codex", "claude"].includes(job.provider))
        throw new TextError("Unknown thread");
      const provider = settings.textProvider === "thread" ? job.provider : settings.textProvider;
      const model =
        settings[provider === "codex" ? "codexTextModel" : "claudeTextModel"] || textModels[provider];
      // One text of a kind is in the making. The latest request wins.
      cancel(kind, about);
      const stop = new AbortController();
      const key = kind + ":" + about;
      running.set(key, stop);
      try {
        const text = await prompt();
        stop.signal.throwIfAborted();
        return await generate({
          provider,
          model,
          prompt: text,
          keys,
          schemas,
          timeout: { title: 45_000, commit: 180_000, pull: 180_000, guide: 600_000 }[kind],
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
