import type { Project, Thread } from "@w-code/contracts";
import type { ThreadEdits } from "../threads/threadEdits";
import { within, type Caller } from "./agentServer";

export type Reach = {
  /** The threads of the open projects, with what their running turns did so far. */
  read: () => Promise<Thread[]>;
  projects: () => Project[];
  rootOf: (thread: Thread) => string | undefined;
  running: (thread: string) => boolean;
  edits: ThreadEdits;
};

/** What a call names, looked up. A run reaches no thread that may do more than its own. */
export function reach(deps: Reach) {
  function project(id: string | undefined, caller: Caller) {
    const wanted = id ?? caller.project;
    const found = deps.projects().find((item) => item.id === wanted && !item.archived);
    if (!found) throw Error("Unknown project. Use an id from list_projects.");
    return found;
  }
  async function find(id: string) {
    const thread = (await deps.read()).find((item) => item.id === id);
    if (!thread) throw Error("Unknown thread. Use an id from list_threads.");
    return thread;
  }
  return {
    project,
    find,
    /** Where a call about pull requests or issues looks: the caller's checkout, or another project. */
    root: (id: string | undefined, caller: Caller) =>
      id === undefined || id === caller.project ? caller.root : project(id, caller).root,
    async thread(id: string | undefined, caller: Caller) {
      const thread = await find(id ?? caller.thread);
      if (thread.id === caller.thread) return thread;
      if (thread.movedTo) throw Error("That thread moved to another machine.");
      if (!within(thread.access, caller.access))
        throw Error(
          `This thread runs in ${caller.access}, so it cannot use a thread that runs in ${thread.access}.`,
        );
      return thread;
    },
  };
}
export const notDelegate = (caller: Caller) => !caller.delegate;
