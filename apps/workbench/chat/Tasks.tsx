import { useState } from "react";
import { ChevronRight, Circle, CircleCheck, ListTodo, LoaderCircle } from "lucide-react";
import type { Thread } from "../../../packages/protocol";
import { taskList } from "./taskList";

const icons = { pending: Circle, running: LoaderCircle, completed: CircleCheck };
const words = { pending: "Pending", running: "Running", completed: "Completed" };

/** What the agent still has to do in this turn, by its own list. */
export function Tasks({ thread, busy }: { thread: Thread; busy: boolean }) {
  const [shown, show] = useState(false);
  const { tasks, done, note } = taskList(thread, busy);
  if (!tasks.length) return null;
  return (
    <section className="chat-banner chat-queue chat-subagents scroll" aria-label="Tasks">
      <button className="row" aria-expanded={shown} onClick={() => show(!shown)}>
        <ListTodo aria-hidden />
        <strong>Tasks</strong>
        <span className="chat-task-count" aria-label={`${done} of ${tasks.length} completed`}>
          {done}/{tasks.length}
        </span>
        <span className="fill chat-queue-note">{!shown && note}</span>
        <ChevronRight aria-hidden />
      </button>
      {shown && (
        <ol className="chat-tasks">
          {tasks.map(({ text, status }, i) => {
            const Icon = icons[status];
            return (
              <li key={i} data-status={status} aria-current={status === "running" ? "step" : undefined}>
                <Icon aria-label={words[status]} className={status === "running" ? "spin" : ""} />
                {text}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
