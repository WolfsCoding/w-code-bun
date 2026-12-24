import { Goal } from "lucide-react";
import type { Thread } from "../../../packages/protocol";
import { Banner } from "./Banner";
import { goalOf, goalTitle } from "./goal";

export function GoalNotice({
  thread,
  busy,
  send,
}: {
  thread: Thread;
  busy: boolean;
  /** Sends a message without touching the draft. */
  send: (prompt: string) => void;
}) {
  const goal = goalOf(thread);
  if (!goal) return null;
  return (
    <Banner className="chat-goal" icon={<Goal />} title={goalTitle(goal, busy)} detail={goal.objective}>
      {/* Stop pauses it, so there is nothing to do here before the turn ends. */}
      {!busy && (
        <>
          {goal.status !== "complete" && <button onClick={() => send("/goal resume")}>Resume</button>}
          <button onClick={() => send("/goal clear")}>Clear</button>
        </>
      )}
    </Banner>
  );
}
