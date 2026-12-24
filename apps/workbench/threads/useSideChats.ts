import { useState, type Dispatch, type SetStateAction } from "react";
import type { State, Thread } from "../../../packages/protocol";
import { isBlank } from "../app/state";
import { createSideChat, sideChatsOf, sideResult } from "./sideChats";

/** Which side chat stands beside each thread, and what the user does with them. */
export function useSideChats(
  state: State,
  set: Dispatch<SetStateAction<State>>,
  patch: (change: Partial<Thread> | ((thread: Thread) => Partial<Thread>), id: string) => void,
) {
  const [open, setOpen] = useState<Record<string, string | undefined>>({});
  const shown = (parent: string) => {
    const id = open[parent];
    return id === undefined ? undefined : state.threads.find((thread) => thread.id === id);
  };
  /** Shows a side chat in place of the open one. One that was never used goes. */
  function show(parent: string, side?: Thread) {
    const before = open[parent];
    setOpen((old) => ({ ...old, [parent]: side?.id }));
    set((s) => {
      const threads = s.threads
        .filter((thread) => thread.id !== before || before === side?.id || !isBlank(thread))
        .map((thread) =>
          thread.unread && (thread.id === before || thread.id === side?.id)
            ? { ...thread, unread: false }
            : thread,
        );
      const known = !side || threads.some((thread) => thread.id === side.id);
      return { ...s, threads: known ? threads : [...threads, side] };
    });
  }
  return {
    shown,
    list: (parent: string) => sideChatsOf(state.threads, parent),
    show,
    /** Opens a new side chat, or the open one that is still empty. */
    start(parent: Thread) {
      const current = shown(parent.id);
      const side = current && isBlank(current) ? current : createSideChat(parent);
      show(parent.id, side);
      return side;
    },
    /** Attaches what was said to the parent's next message. */
    bring(side: Thread) {
      const result = sideResult(side);
      if (result && side.parent)
        patch(
          ({ attachments = [] }) => ({
            attachments: [...attachments.filter((item) => item.name !== result.name), result],
          }),
          side.parent,
        );
    },
  };
}
