import { useState } from "react";
import type { Thread } from "../../../packages/protocol";
import { callIn } from "../app/api";
import { firstMessage, titled } from "./titles";

export function useTitles(
  patch: (change: (thread: Thread) => Partial<Thread>, id: string) => void,
  rootOf: (thread: Thread) => string | undefined,
  notify: (message: string) => void,
  report: (error: string) => void,
) {
  // In memory only. After a reload the thread keeps the title it had.
  const [writing, setWriting] = useState<Record<string, boolean>>({});
  async function write(thread: Thread, message: string, previous?: string) {
    const { id, provider, account, title } = thread;
    const root = rootOf(thread);
    if (!root || writing[id]) return;
    setWriting((old) => ({ ...old, [id]: true }));
    try {
      const request = { thread: id, provider, account, message, previous };
      const next = await callIn(root, "generateTitle", request);
      if (previous === next) notify("The current title already fits this thread.");
      else patch(titled(next, title), id);
    } finally {
      setWriting((old) => ({ ...old, [id]: false }));
    }
  }
  return {
    writing,
    /** Titles a thread from the message that started it. A failure keeps the title it has. */
    name: (thread: Thread, message: string) => void write(thread, message).catch(() => {}),
    regenerate(thread: Thread) {
      const message = firstMessage(thread);
      if (message)
        write(thread, message, thread.title).catch((error: Error) =>
          report("Could not write a new title. " + error.message),
        );
    },
  };
}
export type Titles = ReturnType<typeof useTitles>;
