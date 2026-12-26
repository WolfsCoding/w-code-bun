import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { Outcome } from "../agents/delegatedTasks";
import type { Project, State, Thread } from "@w-code/contracts";
import { attempt, disconnected, refuse, threadMethod, type TurnCallback } from "./threadEffects";

type Deps = {
  store: { read: () => State; write: (state: State, loaded: string[]) => void; open: () => Project[] };
  /** The pages get a project's threads again. */
  reload: (project: string) => void;
  /** Threads the host started that no saved state holds yet, and what to do once one does. */
  unsaved: (projects: Project[]) => Thread[];
  delivered: (threads: Thread[]) => void;
};

const PAGE_SAVES = 3000;
export type TurnEnd = { turn: string; outcome: Outcome };

/**
 * Lets the host change saved threads. Every page gets the change as if another page had made it.
 * It also tells when turns end.
 */
export function threadEdits({ store, reload, unsaved, delivered }: Deps) {
  let persisted = Deferred.makeUnsafe<void>();
  const ends = new Map<string, Set<(end: TurnEnd) => void>>();

  /** Waits until a page saved the thread as `ready` wants it. Undefined when none did in time. */
  const saved = Effect.fn("ThreadEdits.saved")(function* (
    id: string,
    ready: (thread: Thread) => boolean = () => true,
    limit = PAGE_SAVES,
  ) {
    const wait = Effect.gen(function* () {
      for (;;) {
        const next = persisted;
        const found = yield* attempt("check the saved thread", () => {
          const item = store.read().threads.find((thread) => thread.id === id);
          return item && ready(item) ? item : undefined;
        });
        if (found) return found;
        yield* Deferred.await(next);
      }
    });
    return yield* Effect.timeoutOrElse(wait, {
      duration: limit,
      orElse: () => Effect.succeed(undefined),
    });
  });

  const edit = Effect.fn("ThreadEdits.edit")(function* (
    id: string,
    change: (thread: Thread) => Partial<Thread>,
    signal?: AbortSignal,
  ) {
    // A page that has the thread and has not saved it yet would take the change back.
    // Direct callers can abort via the signal, MCP can also interrupt the entire fiber.
    const wait = saved(id);
    const known = signal ? yield* Effect.raceFirst(wait, disconnected(signal)) : yield* wait;
    // Keep the read, patch and write synchronous so parallel edits cannot overwrite one another.
    const updated = yield* attempt("edit a thread", () => {
      signal?.throwIfAborted();
      const state = store.read();
      const before = (known ? state.threads : unsaved(store.open())).find((thread) => thread.id === id);
      if (!before) return;
      const patch = change(before);
      if (!Object.keys(patch).length) return before;
      const thread = { ...before, ...patch };
      const threads = known
        ? state.threads.map((item) => (item.id === id ? thread : item))
        : [thread, ...state.threads];
      signal?.throwIfAborted();
      store.write({ ...state, threads }, [thread.project]);
      if (!known) delivered([thread]);
      reload(thread.project);
      return thread;
    });
    if (!updated) return yield* refuse("Unknown thread. Use an id from list_threads.");
    return updated;
  });

  const end = Effect.fn("ThreadEdits.end")(function* (id: string) {
    return yield* Effect.callback<TurnEnd>((resume) => {
      const waiting = ends.get(id) ?? new Set<(end: TurnEnd) => void>();
      const finish = (result: TurnEnd) => resume(Effect.succeed(result));
      waiting.add(finish);
      ends.set(id, waiting);
      return Effect.sync(() => {
        waiting.delete(finish);
        if (!waiting.size && ends.get(id) === waiting) ends.delete(id);
      });
    });
  });

  return {
    saved: threadMethod(saved),
    /** Called once a page's state was saved. */
    persisted() {
      const prior = persisted;
      persisted = Deferred.makeUnsafe<void>();
      Deferred.doneUnsafe(prior, Exit.void);
    },
    edit: threadMethod(edit),
    /** How the turn that runs in the thread ends. */
    end: threadMethod(end),
    ended(id: string, end: TurnEnd) {
      const waiting = ends.get(id) ?? [];
      ends.delete(id);
      for (const resolve of waiting) resolve(end);
    },
  };
}
type Edits = ReturnType<typeof threadEdits>;
/** Existing host integrations may inject plain Promise callbacks. */
export type ThreadEdits = {
  [K in keyof Edits]: Edits[K] extends (...args: infer Args) => Promise<infer A>
    ? TurnCallback<Args, A>
    : Edits[K];
};
