import { useSyncExternalStore } from "react";
import { CircleCheck } from "@w-code/icons";
import { age } from "../app/state";
import { clock } from "./compaction";

/** Ends the conversation of a settled thread. */
export function SettledLine({ at, reopen }: { at?: number; reopen: () => void }) {
  const since = useSyncExternalStore(clock, () => at && age(at));
  return (
    <div className="chat-settled">
      <CircleCheck />
      <span>Settled{since && (since === "now" ? " just now" : ` ${since} ago`)}</span>
      <span aria-hidden="true">·</span>
      <button onClick={reopen}>Un-settle</button>
    </div>
  );
}
