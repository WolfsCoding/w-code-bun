import type { State, Thread } from "@w-code/contracts";

type Deps = {
  store: { read: () => State; write: (state: State, loaded: string[]) => void };
  /** Hears which threads the saved state holds now, so nothing is kept beside it. */
  delivered: (threads: Thread[]) => void;
  /** The pages get a project's threads again. */
  reload: (project: string) => void;
};

/**
 * Changes a thread in the saved state. Every page gets the change as if another page had made it.
 * `thread` has all its turns, also those no page has saved: a turn found in the journal alone
 * would set the thread back to what that turn ran with.
 */
export function changeThread(
  { store, delivered, reload }: Deps,
  thread: Thread,
  patch: Partial<Thread>,
) {
  const next = { ...thread, ...patch };
  const state = store.read();
  const known = state.threads.some((item) => item.id === thread.id);
  const threads = known
    ? state.threads.map((item) => (item.id === thread.id ? next : item))
    : [next, ...state.threads];
  store.write({ ...state, threads }, [thread.project]);
  delivered([next]);
  reload(thread.project);
}
