import type { DragEvent, MouseEvent } from "react";
import { Circle, CircleCheck, CirclePause, SquarePen } from "lucide-react";
import type { Todo } from "../../../packages/protocol";
import { age } from "../app/state";
import { dateTime, type TimeFormat } from "../app/time";
import { agentIcons } from "./icons";
import { needsYou, priorities, since, statuses, titleOf, type Agent, type Status } from "./model";

const DAY = 86_400_000;
/** The one step that usually comes next, by status. */
const next: Partial<Record<Status, [label: string, status: Status]>> = {
  open: ["Start", "doing"],
  doing: ["To review", "review"],
  blocked: ["Unblock", "doing"],
  review: ["Mark done", "done"],
};

export function TodoCard({
  todo,
  agent,
  current,
  marked,
  timeFormat,
  open,
  move,
  edit,
  startThread,
  openThread,
  menu,
  drag,
  drop,
}: {
  todo: Todo;
  /** Absent when no thread was started from the todo. */
  agent?: Agent;
  /** Whether its details are open. */
  current: boolean;
  /** Whether a dragged todo would land in front of it. */
  marked: boolean;
  timeFormat?: TimeFormat;
  open: () => void;
  move: (status: Status) => void;
  edit: (patch: Pick<Todo, "steps">) => void;
  startThread: () => void;
  openThread: () => void;
  menu: (e: MouseEvent) => void;
  drag: (e: DragEvent) => void;
  drop: Pick<React.ComponentProps<"li">, "onDragOver" | "onDrop">;
}) {
  const { status, steps = [], priority } = todo;
  const name = titleOf(todo);
  const done = status === "done";
  const asks = needsYou(todo, agent);
  const step = status === "doing" ? steps.find((item) => !item.done) : undefined;
  const finished = steps.filter((item) => item.done).length;
  const AgentIcon = agent && agentIcons[agent.state];
  const action = next[status];
  const old = !done && Date.now() - since(todo) >= DAY;
  return (
    <li
      className="todo-card"
      data-todo={todo.id}
      data-status={status}
      data-asks={asks || undefined}
      data-current={current || undefined}
      data-drop={marked || undefined}
      draggable
      onDragStart={drag}
      onContextMenu={menu}
      {...drop}
    >
      <div className="todo-main">
        <button
          className="todo-mark"
          data-tip={done ? "Reopen" : "Mark done"}
          aria-label={(done ? "Reopen: " : "Mark done: ") + name}
          onClick={() => move(done ? "open" : "done")}
        >
          {done ? <CircleCheck /> : <Circle />}
        </button>
        <button className="todo-title" aria-expanded={current} onClick={open}>
          {name}
        </button>
      </div>
      {status === "blocked" && (
        <button className="todo-reason" onClick={open}>
          {todo.blockedBy?.trim() ? "Waiting for " + todo.blockedBy.trim() : "Add what it waits for"}
        </button>
      )}
      {!done && steps.length > 0 && (
        <div className="todo-steps">
          <div className="todo-bar" role="img" aria-label={`${finished} of ${steps.length} steps done`}>
            {steps.map((item) => (
              <i key={item.id} data-done={item.done || undefined} />
            ))}
          </div>
          {step && (
            <label key={step.id}>
              <input
                type="checkbox"
                className="wc-check"
                checked={false}
                onChange={() =>
                  edit({
                    steps: steps.map((item) => (item === step ? { ...item, done: true } : item)),
                  })
                }
              />
              <span className="clip">{step.text}</span>
            </label>
          )}
        </div>
      )}
      {!done && (
        <div className="todo-foot">
          {priority && (
            <span className="todo-priority" data-priority={priority}>
              {priorities[priority]}
            </span>
          )}
          {old && (
            <span
              className="todo-age"
              data-tip={statuses[status] + " since " + dateTime(since(todo), timeFormat)}
            >
              {age(since(todo))}
            </span>
          )}
          <span className="fill" />
          {!agent && (status === "open" || status === "doing") && (
            <button
              data-tip="Start a thread"
              aria-label={"Start a thread: " + name}
              onClick={startThread}
            >
              <SquarePen />
            </button>
          )}
          {status === "doing" && (
            <button data-tip="Blocked" aria-label={"Blocked: " + name} onClick={() => move("blocked")}>
              <CirclePause />
            </button>
          )}
          {action && (
            <button
              className="todo-next"
              aria-label={action[0] + ": " + name}
              onClick={() => move(action[1])}
            >
              {action[0]}
            </button>
          )}
        </div>
      )}
      {!done && agent && AgentIcon && (
        <button
          className="todo-agent"
          data-agent={agent.state}
          aria-label={agent.text + ". Open thread: " + name}
          onClick={openThread}
        >
          <AgentIcon className={agent.state === "working" ? "spin" : undefined} />
          <span className="clip">{agent.text}</span>
          <span className="todo-go">Open thread</span>
        </button>
      )}
    </li>
  );
}
