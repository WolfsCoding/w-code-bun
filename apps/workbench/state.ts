import type { Info, Thread, State, Provider } from "../../packages/protocol";
import { freshThreadDefaults, resolvePreferences } from "../../packages/preferences";

export function createThread(provider: Provider, parent?: Thread): Thread {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    title: parent ? "Fork · " + parent.title : "New thread",
    parent: parent?.id,
    provider,
    effort: parent?.effort,
    model: parent?.model ?? "",
    access: "read-only",
    messages: parent?.messages.slice() ?? [],
    pinned: false,
    tabs: parent?.tabs ?? [],
    active: parent?.active ?? "",
    settled: false,
    updated: now,
    createdAt: now,
    draft: "",
  };
}
export function initial(info: Info): State {
  if (info.state) {
    // Older builds stored "dark" even when the user had never chosen a theme.
    const { installed, theme } = info.state;
    return {
      ...info.state,
      installed: installed.filter((id) => id !== "midnight"),
      theme: theme === "dark" && !installed.includes("dark-2026") ? "midnight" : theme,
    };
  }
  const thread = createThread(info.providers.codex ? "codex" : "claude");
  if (info.preferences)
    Object.assign(thread, freshThreadDefaults(thread, resolvePreferences(info.preferences)));
  return {
    threads: [thread],
    current: thread.id,
    installed: [],
    theme: "midnight",
    fontSize: 13,
    wordWrap: false,
  };
}

// Adapted from T3 Code packages/client-runtime/src/operations/threadTitle.ts.
export function titleSeed(value: string) {
  const text = value.trim().replace(/\s+/gu, " ").normalize("NFC");
  const chars = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
    (part) => part.segment,
  );
  return chars.length > 50 ? chars.slice(0, 50).join("").trimEnd() + "…" : text || "New thread";
}
export function promptFor(thread: Thread, prompt: string) {
  if (thread.sessionId || !thread.messages.length) return prompt;
  const prior = thread.messages
    .filter((m) => m.role !== "error")
    .map((m) => m.role + ": " + m.text)
    .join("\n")
    .slice(-24000);
  return "Earlier conversation for context:\n" + prior + "\n\nCurrent request:\n" + prompt;
}
export function age(time: number) {
  const min = Math.floor((Date.now() - time) / 60000);
  return min < 1
    ? "now"
    : min < 60
      ? min + "m"
      : min < 1440
        ? Math.floor(min / 60) + "h"
        : Math.floor(min / 1440) + "d";
}
export const nameOf = (path: string) => path.split("/").pop() || path;
export function language(path: string) {
  const key = path.split(".").pop()?.toLowerCase() || "";
  return (
    (
      {
        ts: "TypeScript",
        tsx: "TypeScript React",
        js: "JavaScript",
        jsx: "JavaScript React",
        json: "JSON",
        md: "Markdown",
        css: "CSS",
        html: "HTML",
        py: "Python",
        rs: "Rust",
        go: "Go",
        sh: "Shell",
        yaml: "YAML",
      } as Record<string, string>
    )[key] || "Plain text"
  );
}
export type Panel =
  "Threads" | "Explorer" | "Search" | "Source Control" | "Extensions" | "Settings" | "Issues" | "W Connect" | "Pull Requests";
