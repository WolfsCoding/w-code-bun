import { useEffect, useSyncExternalStore } from "react";
import type { Thread } from "../../../packages/protocol";
import type { SendMode } from "./useChatRuns";

type Held = { how: SendMode; ready?: true };
/** Sends that wait for files still being attached, by thread. Another thread may be open then. */
let held: ReadonlyMap<string, Held> = new Map();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
function put(thread: string, send?: Held) {
  const next = new Map(held);
  if (send) next.set(thread, send);
  else next.delete(thread);
  held = next;
  for (const listener of listeners) listener();
}

export const useHeld = (thread: string) => useSyncExternalStore(subscribe, () => held.has(thread));
export const holdSend = (thread: string, how: SendMode) => put(thread, { how });
export function dropSend(thread: string) {
  if (held.has(thread)) put(thread);
}
/** Lets a waiting send go. The draft has to hold the files by now. */
export function releaseSend(thread: string) {
  const send = held.get(thread);
  if (send) put(thread, { ...send, ready: true });
}

/** Sends what is ready, from the window that knows every thread's current draft. */
export function useHeldSends(threads: Thread[], send: (thread: Thread, how: SendMode) => void) {
  const waiting = useSyncExternalStore(subscribe, () => held);
  useEffect(() => {
    for (const thread of threads) {
      const item = waiting.get(thread.id);
      if (!item?.ready || held.get(thread.id) !== item) continue;
      put(thread.id);
      send(thread, item.how);
    }
  }, [waiting, threads]);
}
