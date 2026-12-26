import type { ActiveTurn, Message, Project, State, Thread } from ".";

/** The page has to load again: the host no longer knows what it last had. */
export class UnknownPage extends Error {
  constructor() {
    super("This page is out of date. Reload it.");
  }
}

/** What belongs to one screen. It is saved, and never sent to the others. */
export const ownThreadFields: ReadonlySet<string> = new Set<keyof Thread>([
  "draft",
  "attachments",
  "editing",
  "tabs",
  "preview",
  "active",
  "editorGroups",
  "activeGroup",
  "panelWidth",
  "unread",
]);
export const ownStateFields: ReadonlySet<string> = new Set<keyof State>([
  "current",
  "projectScope",
  "threadbar",
  "detailsHidden",
  "recovery",
  "findOptions",
  "closedTabs",
]);

export type ThreadPatch = {
  id: string;
  /** The fields that changed. `null` removes one. */
  fields: Partial<Record<keyof Thread, unknown>>;
  /** With `messages`: turns this page had that were rewound elsewhere. */
  removedTurns?: string[];
};
/** What other pages changed since this one last heard. */
export type SyncChanges = {
  projects?: Project[];
  shared?: Partial<State>;
  added: Thread[];
  patches: ThreadPatch[];
  removed: string[];
  /** Turns other pages started and that still run, to follow. */
  activeTurns: ActiveTurn[];
};

const turnOf = (message: Message) => message.turnId ?? "";
const turnsOf = (messages: Message[]) => Map.groupBy(messages, turnOf);

/** The messages after two pages each changed the ones they had, turn by turn. */
export function mergeMessages(
  base: Message[],
  theirs: Message[],
  mine: Message[],
  equal: (a: unknown, b: unknown) => boolean,
) {
  const before = turnsOf(base);
  const other = turnsOf(theirs);
  const own = turnsOf(mine);
  const finished = (turn: Message[]) =>
    turn.some((message) => message.role === "error" || message.finishedAt !== undefined);
  const merged: Message[] = [];
  for (const [id, turn] of other) {
    const changed = own.get(id);
    if (!changed) {
      // Gone here but known before: this page rewound it.
      if (!before.has(id)) merged.push(...turn);
    } else if (equal(changed, before.get(id)) || (finished(turn) && !finished(changed)))
      merged.push(...turn);
    else merged.push(...changed);
  }
  for (const [id, turn] of own) if (!other.has(id) && !before.has(id)) merged.push(...turn);
  return merged;
}

/** A page's thread with what others changed in it. Turns the host has not heard of yet stay. */
export function applyPatch(thread: Thread, { fields, removedTurns = [] }: ThreadPatch): Thread {
  const next: Record<string, unknown> = { ...thread };
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  if (fields.messages) {
    const messages = fields.messages as Message[];
    const known = new Set([...messages.map(turnOf), ...removedTurns]);
    next.messages = [...messages, ...thread.messages.filter((message) => !known.has(turnOf(message)))];
  }
  return next as Thread;
}

/** The page's state with what other pages changed. */
export function applyChanges(state: State, changes: SyncChanges): State {
  const known = new Set(state.threads.map((thread) => thread.id));
  const gone = new Set(changes.removed);
  const patches = new Map(changes.patches.map((patch) => [patch.id, patch]));
  const threads = [
    ...changes.added.filter((thread) => !known.has(thread.id)),
    ...state.threads
      .filter((thread) => !gone.has(thread.id))
      .map((thread) => {
        const patch = patches.get(thread.id);
        return patch ? applyPatch(thread, patch) : thread;
      }),
  ];
  return {
    ...state,
    ...changes.shared,
    threads,
    current: state.current && gone.has(state.current) ? null : state.current,
  };
}
