import { useRef } from "react";
import { flushSync } from "react-dom";
import type { Thread } from "../../../packages/protocol";
import { call } from "../app/api";
import type { SendMode } from "../chat/useChatRuns";
import { inFolder } from "./moves";

type Send = (thread: Thread, how?: SendMode) => void;

/** `send`, but the first message of a thread without a project makes a folder for it. */
export function useOwnFolders(input: {
  scratch?: string;
  threads: Thread[];
  patch: (change: Partial<Thread>, id: string) => void;
  send: Send;
  report: (error: unknown) => void;
}): Send {
  const latest = useRef(input);
  latest.current = input;
  const making = useRef(new Set<string>());
  return (thread, how) => {
    const { id, title, draft } = thread;
    if (thread.project !== input.scratch || thread.worktree || thread.side || thread.messages.length)
      return input.send(thread, how);
    if (making.current.has(id)) return;
    making.current.add(id);
    call("ownFolder", id, title === "New thread" ? draft : title)
      .then((folder) => {
        flushSync(() => latest.current.patch(inFolder(folder), id));
        const { threads, send } = latest.current;
        send(threads.find((item) => item.id === id) ?? { ...thread, ...inFolder(folder) }, how);
      })
      .catch(input.report)
      .finally(() => making.current.delete(id));
  };
}
