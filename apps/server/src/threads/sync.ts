import { Context, Effect, Layer } from "effect";
import { ProjectStore } from "../projects/projects";
import { persist, syncMethod, PersistenceError } from "./persistence";
import type { ActiveTurn, Project, State, Thread } from "@w-code/contracts";
import {
  mergeMessages,
  ownStateFields,
  ownThreadFields,
  UnknownPage,
  type SyncChanges,
  type ThreadPatch,
} from "@w-code/contracts/sync";

type Shared = Omit<State, "threads">;
type Page = {
  threads: Map<string, Thread>;
  shared: Shared;
  projects: Project[];
  /** Turns this page started or follows. Their text reaches it through the journal. */
  turns: Set<string>;
  /** The save after which this page had everything, so that its next one needs no merge. */
  revision: number;
  /** What it had before its last save. */
  before?: Pick<Page, "threads" | "shared">;
  wake?: () => void;
  timer?: Timer;
};
type Store = {
  read: () => State;
  write: (state: State, loaded: string[]) => void;
  list: () => Project[];
  open: () => Project[];
  threads: (project: Project) => readonly Thread[];
  reset: () => void;
};

type SyncStore = {
  [K in keyof Store]: (
    ...args: Parameters<Store[K]>
  ) => Effect.Effect<ReturnType<Store[K]>, PersistenceError>;
};

const MAX_PAGES = 12;
const equal = (a: unknown, b: unknown) => Bun.deepEquals(a, b);
const isUnstarted = (thread: Thread) => !thread.messages.length && thread.title === "New thread";

/** A page refreshing its baseline still has its own drafts, selection and open tabs. */
function onScreen<T extends object>(saved: T, previous: Partial<T>, fields: ReadonlySet<string>) {
  const result = { ...saved };
  for (const name of fields) {
    const key = name as keyof T;
    const value = previous[key];
    if (value === undefined) delete result[key];
    else result[key] = value;
  }
  return result;
}

const blank: Partial<Thread> = { tabs: [], active: "", draft: "" };

/** Merges `mine` into `theirs`: what this page left alone since `base` keeps the other's value. */
function mergeThread(base: Thread, theirs: Thread, mine: Thread): Thread {
  const merged: Record<string, unknown> = { ...theirs };
  const before = base as Record<string, unknown>;
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    const value = (mine as Record<string, unknown>)[key];
    if (equal(value, before[key])) continue;
    if (value === undefined) delete merged[key];
    else if (key === "messages")
      merged[key] = mergeMessages(base.messages, theirs.messages, mine.messages, equal);
    else merged[key] = value;
  }
  return merged as Thread;
}

/**
 * Lets several pages work on one saved state. Each page has a base: what it last sent or was
 * sent. Threads in a base or in the store are never changed in place.
 */
export function makeStateSync(store: SyncStore, running: () => ActiveTurn[]) {
  const pages = new Map<string, Page>();
  let shared: Shared | undefined;
  let revision = 0;

  const threadsOf = store.threads;
  const sharedOf = Effect.fn("StateSync.shared")(function* () {
    if (!shared) {
      const { threads: _, ...rest } = yield* store.read();
      shared = rest;
    }
    return shared;
  });
  function find(id: string) {
    const page = pages.get(id);
    if (!page) throw new UnknownPage();
    // The map keeps the page used last at its end.
    pages.delete(id);
    pages.set(id, page);
    return page;
  }
  function changed() {
    revision++;
    for (const page of pages.values())
      page.timer ??= setTimeout(() => {
        page.timer = undefined;
        page.wake?.();
      }, 150);
  }
  const allThreads = Effect.fn("StateSync.allThreads")(function* () {
    const threads = new Map<string, Thread>();
    for (const project of yield* store.open())
      for (const thread of yield* threadsOf(project)) threads.set(thread.id, thread);
    return threads;
  });
  const saved = Effect.fn("StateSync.saved")(function* (id: string) {
    for (const project of yield* store.open()) {
      const found = (yield* threadsOf(project)).find((thread) => thread.id === id);
      if (found) return found;
    }
  });
  const merge = Effect.fn("StateSync.merge")(function* (
    page: Page,
    mine: Thread[],
    theirs: readonly Thread[],
    stays: (thread: Thread) => boolean,
  ) {
    const rest = new Map(theirs.map((thread) => [thread.id, thread]));
    const merged = new Map<string, Thread>();
    for (const thread of mine) {
      const base = page.threads.get(thread.id);
      // This page moved the thread here. Until its old project is saved too, it is still in there.
      const moved = base && base.project !== thread.project;
      const other = rest.get(thread.id) ?? (moved ? yield* saved(thread.id) : undefined);
      if (base && other)
        merged.set(thread.id, base === other ? thread : mergeThread(base, other, thread));
      // Known before and gone now: another page deleted it.
      else if (!base) merged.set(thread.id, thread);
    }
    const kept = theirs.flatMap((thread) => {
      const own = merged.get(thread.id);
      merged.delete(thread.id);
      return own ?? (stays(thread) ? thread : []);
    });
    return [...merged.values(), ...kept];
  });
  function leave(id: string) {
    clearTimeout(pages.get(id)?.timer);
    pages.delete(id);
  }
  const lookup = (id: string) => persist("sync.page", () => find(id));
  const active = () => persist("sync.running", running);
  return {
    /** A page loaded. It starts from what is saved. */
    join: Effect.fn("StateSync.join")(function* (id: string) {
      const threads = yield* allThreads();
      const base = yield* sharedOf();
      const projects = yield* store.list();
      const turns = yield* active();
      // Reinitializing after a lost sync response keeps the live socket and its unsubscribe.
      const page = pages.get(id);
      if (page) {
        for (const [id, thread] of threads) {
          const previous = page.threads.get(id);
          if (!previous && isUnstarted(thread)) threads.delete(id);
          else threads.set(id, onScreen(thread, previous ?? blank, ownThreadFields));
        }
      }
      const loaded = {
        threads,
        shared: page ? onScreen(base, page.shared, ownStateFields) : base,
        projects,
        turns: new Set(turns.map((turn) => turn.id)),
        revision,
      };
      if (page) {
        Object.assign(page, loaded, { before: undefined });
        pages.delete(id);
      }
      pages.set(id, page ?? loaded);
      if (pages.size > MAX_PAGES) leave(pages.keys().next().value!);
    }),
    leave: (id: string) => Effect.sync(() => leave(id)),
    /** Calls `wake` when other pages changed something. */
    listen: Effect.fn("StateSync.listen")(function* (id: string, wake: () => void) {
      const page = yield* lookup(id);
      page.wake = wake;
      return () => {
        if (page.wake === wake) page.wake = undefined;
      };
    }),
    /** This page gets the turn's events itself. */
    follows: (id: string | undefined, turn: string) =>
      Effect.sync(() => {
        if (id) pages.get(id)?.turns.add(turn);
      }),
    changed: () => Effect.sync(changed),
    /**
     * Saves a page's state and returns it as saved. A caller without an id replaces what is there.
     * With `partial`, a thread the state leaves out stays as it is, unless `removed` names it.
     */
    write: Effect.fn("StateSync.write")(function* (
      id: string | undefined,
      state: State,
      loaded: string[],
      partial = false,
      removed: string[] = [],
    ) {
      const gone = new Set(removed);
      const { threads, ...mine } = state;
      const page = id === undefined ? undefined : yield* lookup(id);
      let next = state;
      if (partial && !page)
        return yield* Effect.fail(
          new PersistenceError({ operation: "sync.write", cause: new UnknownPage() }),
        );
      if (page) page.before = { threads: new Map(page.threads), shared: page.shared };
      if (page && (partial || page.revision !== revision)) {
        const theirs = yield* sharedOf();
        const merged: Record<string, unknown> = { ...theirs };
        const before = page.shared as Record<string, unknown>;
        for (const key of new Set([...Object.keys(before), ...Object.keys(mine)])) {
          const value = (mine as Record<string, unknown>)[key];
          if (equal(value, before[key])) continue;
          if (value === undefined) delete merged[key];
          else merged[key] = value;
        }
        // Unsaved text is per folder, and two pages can each have some.
        const { recovery: was = {} } = page.shared;
        const { recovery: now = {} } = mine;
        const kept = Object.entries(theirs.recovery ?? {}).filter(([root]) =>
          equal(now[root], was[root]),
        );
        const own = Object.entries(now).filter(([root]) => !equal(now[root], was[root]));
        merged.recovery = Object.fromEntries([...kept, ...own]);
        const combined: Thread[] = [];
        for (const project of yield* store.open()) {
          if (!loaded.includes(project.id)) continue;
          combined.push(
            ...(yield* merge(
              page,
              threads.filter((thread) => thread.project === project.id),
              yield* threadsOf(project),
              (thread) => !page.threads.has(thread.id) || (partial && !gone.has(thread.id)),
            )),
          );
        }
        next = { ...(merged as Shared), threads: combined };
      }
      yield* store.write(next, loaded);
      const { threads: _, ...rest } = next;
      shared = rest;
      if (page) {
        for (const [thread, known] of page.threads)
          if ((!partial || gone.has(thread)) && loaded.includes(known.project))
            page.threads.delete(thread);
        for (const thread of threads) page.threads.set(thread.id, thread);
        page.shared = mine;
      }
      const alone = next === state;
      // A page knows what it saved itself.
      if (page && pages.size === 1) revision++;
      else changed();
      if (page && alone) page.revision = revision;
      return next;
    }),
    /** The last save of this page did not reach the database, so the page still has to send it. */
    revert: Effect.fn("StateSync.revert")(function* (id: string | undefined) {
      yield* store.reset();
      shared = undefined;
      const page = id === undefined ? undefined : pages.get(id);
      if (page?.before) Object.assign(page, page.before, { before: undefined });
      changed();
    }),
    /** A thread as saved. Never to be changed in place. */
    thread: saved,
    /** What this page does not have yet. It counts as sent. */
    changes: Effect.fn("StateSync.changes")(function* (id: string) {
      const page = yield* lookup(id);
      const turns = yield* active();
      const live = new Set(turns.map((turn) => turn.thread));
      const result: SyncChanges = { added: [], patches: [], removed: [], activeTurns: [] };
      const projects = yield* store.list();
      const saved = yield* allThreads();
      const theirs = (yield* sharedOf()) as Record<string, unknown>;
      if (!equal(projects, page.projects)) result.projects = page.projects = projects;
      for (const thread of saved.values()) {
        const base = page.threads.get(thread.id);
        const turn = turns.find((item) => item.thread === thread.id);
        // The page that started the turn saves it first. Until then there is nothing to follow it in.
        const joins =
          turn && !page.turns.has(turn.id) && thread.messages.some((item) => item.turnId === turn.id);
        if (joins) {
          page.turns.add(turn.id);
          result.activeTurns.push(turn);
        }
        if (!base) {
          if (isUnstarted(thread)) continue;
          const sent = onScreen(thread, blank, ownThreadFields);
          result.added.push(sent);
          page.threads.set(thread.id, sent);
          continue;
        }
        if (base === thread) continue;
        const patch: ThreadPatch = { id: thread.id, fields: {} };
        const before = base as Record<string, unknown>;
        const next = { ...before };
        for (const key of new Set([...Object.keys(base), ...Object.keys(thread)])) {
          const value = (thread as Record<string, unknown>)[key];
          if (ownThreadFields.has(key) || equal(value, before[key])) continue;
          // A running turn reaches the page as events. Its saved text would only overwrite them.
          if (key === "messages" && live.has(thread.id) && !joins) continue;
          (patch.fields as Record<string, unknown>)[key] = value ?? null;
          if (value === undefined) delete next[key];
          else next[key] = value;
        }
        if (!Object.keys(patch.fields).length) continue;
        if (patch.fields.messages) {
          const kept = new Set(thread.messages.map((message) => message.turnId));
          const gone = base.messages.flatMap(({ turnId = "" }) => (kept.has(turnId) ? [] : [turnId]));
          if (gone.length) patch.removedTurns = [...new Set(gone)];
        }
        page.threads.set(thread.id, next as Thread);
        result.patches.push(patch);
      }
      for (const thread of page.threads.keys())
        if (!saved.has(thread)) {
          page.threads.delete(thread);
          result.removed.push(thread);
        }
      const before = page.shared as Record<string, unknown>;
      for (const key of Object.keys(theirs)) {
        if (ownStateFields.has(key) || equal(theirs[key], before[key])) continue;
        (result.shared ??= {} as Partial<State>)[key as "todos"] = theirs[key] as State["todos"];
        page.shared = { ...page.shared, [key]: theirs[key] };
      }
      return result;
    }),
    close: () =>
      Effect.sync(() => {
        for (const page of pages.values()) clearTimeout(page.timer);
        pages.clear();
      }),
  };
}

export class StateSync extends Context.Service<StateSync, ReturnType<typeof makeStateSync>>()(
  "w-code/StateSync",
) {
  static layer = (running: () => ActiveTurn[]) =>
    Layer.effect(
      StateSync,
      Effect.gen(function* () {
        const service = makeStateSync(yield* ProjectStore, running);
        yield* Effect.addFinalizer(() => service.close());
        return service;
      }),
    );
}

export function stateSync(store: Store & { effects?: SyncStore }, running: () => ActiveTurn[]) {
  const sync = makeStateSync(
    store.effects ?? {
      read: () => persist("sync.read", () => store.read()),
      list: () => persist("sync.list", () => store.list()),
      open: () => persist("sync.open", () => store.open()),
      write: (state, loaded) => persist("sync.write", () => store.write(state, loaded)),
      threads: (project) => persist("sync.threads", () => store.threads(project)),
      reset: () => persist("sync.reset", () => store.reset()),
    },
    running,
  );
  return {
    join: syncMethod(sync.join),
    leave: syncMethod(sync.leave),
    listen: syncMethod(sync.listen),
    follows: syncMethod(sync.follows),
    changed: syncMethod(sync.changed),
    write: syncMethod(sync.write),
    revert: syncMethod(sync.revert),
    thread: syncMethod(sync.thread),
    changes: syncMethod(sync.changes),
    close: syncMethod(sync.close),
  };
}
