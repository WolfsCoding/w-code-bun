import type { Info, Thread, State, Provider } from "../../../packages/protocol";
import { defaults } from "../../../packages/preferences";

/** `home` is the project the thread belongs to, with the worktree it works in if it has one. */
export function createThread(
  provider: Provider,
  home: Pick<Thread, "project" | "worktree">,
  parent?: Thread,
): Thread {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    project: home.project,
    ...(home.worktree ? { worktree: home.worktree } : {}),
    title: parent ? "Fork · " + parent.title : "New thread",
    parent: parent?.id,
    provider,
    ...(parent?.account !== undefined ? { account: parent.account } : {}),
    effort: parent?.effort,
    ...(parent?.agentOptions ? { agentOptions: parent.agentOptions } : {}),
    ...(parent?.speed ? { speed: parent.speed } : {}),
    ...(parent?.ultracode ? { ultracode: true } : {}),
    model: parent?.model ?? "",
    access: parent?.access ?? defaults.defaultAccess,
    messages: parent?.messages.slice() ?? [],
    pinned: false,
    tabs: parent?.tabs ?? [],
    active: parent?.active ?? "",
    settled: false,
    updated: now,
    createdAt: now,
    draft: "",
    ...(parent?.folders ? { folders: parent.folders } : {}),
  };
}
/** A thread that takes no messages. */
export const isClosed = (t: Thread) => t.settled || !!t.movedTo;
/** A thread nothing was typed into or done with. No list shows it, and New Thread returns to it. */
export function isBlank(t: Thread) {
  return !(
    t.title !== "New thread" ||
    t.messages.length ||
    t.draft.trim() ||
    t.attachments?.length ||
    t.queue?.length ||
    t.pinned ||
    t.settled ||
    t.archivedAt ||
    t.snoozedUntil ||
    t.issues?.length ||
    t.pullRequests?.length
  );
}
/** Whether the lists of threads show it. */
export const isListed = (t: Thread) => !t.side && !isBlank(t);
export function initial(info: Info): State {
  // Older builds stored "dark" even when the user had never chosen a theme.
  const { installed, theme } = info.state;
  return {
    ...info.state,
    installed: installed.filter((id) => id !== "midnight"),
    theme: theme === "dark" && !installed.includes("dark-2026") ? "midnight" : theme,
  };
}

export { promptFor } from "../../../packages/protocol/handoff";
export { titleSeed } from "../../../packages/protocol/transcript";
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
export function positionLabel(line: number, column: number, selected = 0) {
  return selected ? `Ln ${line}, Col ${column} (${selected} selected)` : `${line}:${column}`;
}
export type Panel =
  | "Threads"
  | "Explorer"
  | "Search"
  | "Source Control"
  | "Devices"
  | "Extensions"
  | "Settings"
  | "W Connect"
  | Page;
/** What the bar on the left opens in place of the editor and the side panel. */
export type Page = "Pull Requests" | "Issues";
export const isPage = (panel: Panel | undefined): panel is Page =>
  panel === "Pull Requests" || panel === "Issues";
