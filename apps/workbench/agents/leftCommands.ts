import { useSyncExternalStore } from "react";
import type { LeftCommands } from "../../../packages/protocol/background";

const none: LeftCommands["commands"] = [];
let list: LeftCommands[] = [];
const listeners = new Set<() => void>();
export function setLeftCommands(next: LeftCommands[]) {
  list = next;
  for (const notify of listeners) notify();
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}
/** The commands that agents left running, by thread. */
export const useLeftCommands = () => useSyncExternalStore(subscribe, () => list);
export const commandsOf = (list: LeftCommands[], thread: string) =>
  list.find((item) => item.thread === thread)?.commands ?? none;
