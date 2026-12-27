import { useState, type Dispatch, type SetStateAction } from "react";
import type { State, Thread } from "@w-code/contracts";
import { isBlank } from "../app/state";
import { createSideChat, sideChatsOf, sideResult, type SideTarget } from "./sideChats";

/** Which side chat stands beside each thread, and what the user does with them. */
export function useSideChats(
  state: State,
  set: Dispatch<SetStateAction<State>>,
  patch: (change: Partial<Thread> | ((thread: Thread) => Partial<Thread>), id: string) => void,
) {
  const [open, setOpen] = useState<Record<string, { id: string; target: SideTarget } | undefined>>({});
  const shown = (parent: string) => {
    const id = open[parent]?.id;
    return id === undefined ? undefined : state.threads.find((thread) => thread.id === id);
  };
  /** Shows a side chat in place of the open one. One that was never used goes. */
  function show(parent: string, side?: Thread, target: SideTarget = "panel") {
    const before = open[parent]?.id;
    setOpen((old) => ({ ...old, [parent]: side && { id: side.id, target } }));
    set((s) => {
      const threads = s.threads
        .filter(
          (thread) => thread.id !== before || before === side?.id || !thread.side || !isBlank(thread),
        )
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
    target: (parent: string) => open[parent]?.target,
    list: (parent: string) => sideChatsOf(state.threads, parent),
    show,
    /** Opens a new side chat, or the open one that is still empty. */
    start(parent: Thread, target: SideTarget) {
      const current = shown(parent.id);
      const side = current?.side && isBlank(current) ? current : createSideChat(parent);
      show(parent.id, side, target);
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
