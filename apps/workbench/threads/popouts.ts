import type { AgentReply, AgentRequest } from "../../../packages/agents";
import type { Preferences } from "../../../packages/preferences";
import type { Info, Message, Project, Stashed, Thread } from "../../../packages/protocol";
import type { LeftCommands } from "../../../packages/protocol/background";
import type { Look } from "../../../packages/themes";
import type { ShownAccount } from "../agents/accounts";
import type { SendMode } from "../chat/useChatRuns";

/** All a thread's own window shows. The main window keeps the thread, runs it and saves it. */
export type PopoutView = {
  thread: Thread;
  project: Project;
  status?: string;
  requests?: AgentRequest[];
  titling: boolean;
  branch: string;
  /** Files with unsaved edits in the main window. */
  unsaved: string[];
  scratch?: string;
  info: Pick<Info, "providers" | "desktop" | "scratch" | "policy">;
  accounts: ShownAccount[];
  commands: LeftCommands[];
  suggestion?: string;
  stash: Stashed[];
  preferences: Preferences;
  look: Look;
};
/** What the main window does for a thread in its own window. */
export type PopoutActions = {
  patch: (change: Partial<Thread>) => void;
  send: (how?: SendMode) => void;
  sendQueued: (item?: string) => void;
  resume: (prompt?: string) => void;
  cancel: () => void;
  dismissSuggestion: () => void;
  stash: (entries: Stashed[]) => void;
  respond: (request: string, answer: AgentReply) => void;
  fork: (through?: number) => void;
  openParent: () => void;
  open: (path: string, line?: number) => void;
  review: (turn: string, step?: string, file?: string) => void;
  restored: (removed: string[]) => void;
  favorites: (models: string[]) => void;
};
export type PopoutCall = {
  [Name in keyof PopoutActions]: { name: Name; args: Parameters<PopoutActions[Name]> };
}[keyof PopoutActions];

/** `messages` replaces those from an index on, so a streamed reply does not send the whole thread. */
export type PopoutChange = {
  view: Partial<Omit<PopoutView, "thread">>;
  thread: Partial<Omit<Thread, "messages">>;
  messages?: { from: number; items: Message[] };
};
export type ToPopout =
  { to: "popouts"; type: "hello" } | { to: "popout"; id: string; change: PopoutChange };
export type ToMain = { to: "main"; id: string } & (
  { type: "ready" } | { type: "focus"; focused: boolean } | ({ type: "call" } & PopoutCall)
);

export const popoutChannel = "wcb-popouts";
/** Held by the window of a thread for as long as it lives. */
export const popoutLock = (id: string) => "wcb-popout-" + id;

function changed<T extends object>(
  before: T | undefined,
  after: T,
  same: (a: unknown, b: unknown) => boolean,
) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after)]) as Set<keyof T>;
  return Object.fromEntries(
    [...keys].filter((key) => !same(before?.[key], after[key])).map((key) => [key, after[key]]),
  ) as Partial<T>;
}

/** What the other window has to change to show `after`, or undefined when it already does. */
export function changesOf(before: PopoutView | undefined, after: PopoutView): PopoutChange | undefined {
  const { thread, ...rest } = after;
  const { thread: shown, ...shownRest } = before ?? {};
  const { messages, ...fields } = thread;
  const { messages: shownMessages, ...shownFields } = shown ?? {};
  const change: PopoutChange = {
    view: changed(
      before && (shownRest as typeof rest),
      rest,
      (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b),
    ),
    thread: changed(shown && (shownFields as typeof fields), fields, Object.is),
  };
  if (messages !== shownMessages) {
    const differs = messages.findIndex((message, i) => message !== shownMessages?.[i]);
    const from = differs < 0 ? messages.length : differs;
    if (from < messages.length || from !== shownMessages?.length)
      change.messages = { from, items: messages.slice(from) };
  }
  return change.messages || Object.keys(change.view).length || Object.keys(change.thread).length
    ? change
    : undefined;
}

export function applyChange(view: PopoutView | undefined, change: PopoutChange): PopoutView {
  const messages = view?.thread.messages ?? [];
  return {
    ...view,
    ...change.view,
    thread: {
      ...view?.thread,
      ...change.thread,
      messages: change.messages
        ? [...messages.slice(0, change.messages.from), ...change.messages.items]
        : messages,
    },
    // The first change holds everything.
  } as PopoutView;
}
