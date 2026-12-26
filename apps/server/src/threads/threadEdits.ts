import type { Outcome } from "../agents/delegatedTasks";
import type { Project, State, Thread } from "@w-code/contracts";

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
  const checks = new Set<() => void>();
  const ends = new Map<string, ((end: TurnEnd) => void)[]>();
  const find = (id: string) => store.read().threads.find((thread) => thread.id === id);

  /** Waits until a page saved the thread as `ready` wants it. Undefined when none did in time. */
  function saved(id: string, ready: (thread: Thread) => boolean = () => true, limit = PAGE_SAVES) {
    return new Promise<Thread | undefined>((resolve) => {
      const finish = (thread?: Thread) => {
        clearTimeout(timer);
        checks.delete(check);
        resolve(thread);
      };
      const check = () => {
        const thread = find(id);
        if (thread && ready(thread)) finish(thread);
      };
      const timer = setTimeout(finish, limit);
      checks.add(check);
      check();
    });
  }
  return {
    saved,
    /** Called once a page's state was saved. */
    persisted() {
      for (const check of [...checks]) check();
    },
    async edit(id: string, change: (thread: Thread) => Partial<Thread>) {
      // A page that has the thread and has not saved it yet would take the change back.
      const known = !!(await saved(id));
      const state = store.read();
      const before = (known ? state.threads : unsaved(store.open())).find((thread) => thread.id === id);
      if (!before) throw Error("Unknown thread. Use an id from list_threads.");
      const patch = change(before);
      if (!Object.keys(patch).length) return before;
      const thread = { ...before, ...patch };
      const threads = known
        ? state.threads.map((item) => (item.id === id ? thread : item))
        : [thread, ...state.threads];
      store.write({ ...state, threads }, [thread.project]);
      if (!known) delivered([thread]);
      reload(thread.project);
      return thread;
    },
    /** How the turn that runs in the thread ends. */
    end: (id: string) =>
      new Promise<TurnEnd>((resolve) => ends.set(id, [...(ends.get(id) ?? []), resolve])),
    ended(id: string, end: TurnEnd) {
      const waiting = ends.get(id) ?? [];
      ends.delete(id);
      for (const resolve of waiting) resolve(end);
    },
  };
}
export type ThreadEdits = ReturnType<typeof threadEdits>;
