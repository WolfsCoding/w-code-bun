import { useEffect, useRef, useState } from "react";
import { MessageSquare, Plus, SquarePen, Trash2, X } from "lucide-react";
import type { Todo } from "../../../packages/protocol";
import { dateTime, type TimeFormat } from "../app/time";
import { Select } from "../ui/Select";
import { statusIcons } from "./icons";
import { priorities, since, statuses, type Agent, type Status } from "./model";

type Priority = NonNullable<Todo["priority"]> | "none";
const statusOptions = (Object.entries(statuses) as [Status, string][]).map(([status, label]) => {
  const Icon = statusIcons[status];
  return [status, label, <Icon key={status} />] as const;
});
const priorityOptions = [["none", "No priority"], ...Object.entries(priorities)] as [Priority, string][];

export function TodoDetails({
  todo,
  agent,
  timeFormat,
  edit,
  move,
  startThread,
  openThread,
  remove,
  close,
}: {
  todo: Todo;
  agent?: Agent;
  timeFormat?: TimeFormat;
  edit: (patch: Partial<Omit<Todo, "id" | "status" | "movedAt">>) => void;
  move: (status: Status) => void;
  startThread: () => void;
  openThread: () => void;
  remove: () => void;
  close: () => void;
}) {
  const [step, setStep] = useState("");
  const panel = useRef<HTMLElement>(null);
  const { steps = [] } = todo;
  useEffect(() => {
    if (!panel.current!.contains(document.activeElement)) panel.current!.focus();
  }, []);
  return (
    <aside
      ref={panel}
      className="todo-details scroll"
      aria-label="Todo details"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing) return;
        e.preventDefault();
        close();
      }}
    >
      <div className="todo-fields row">
        <Select label="Status" value={todo.status} options={statusOptions} onChange={move} />
        <Select<Priority>
          label="Priority"
          value={todo.priority ?? "none"}
          options={priorityOptions}
          onChange={(value) => edit({ priority: value === "none" ? undefined : value })}
        />
        <span className="fill" />
        <button data-tip="Close" aria-label="Close details" onClick={close}>
          <X />
        </button>
      </div>
      <textarea
        className="todo-name"
        aria-label="Title"
        placeholder="Title"
        rows={1}
        value={todo.title}
        onChange={(e) => edit({ title: e.target.value.replace(/\n/g, " ") })}
      />
      {todo.status === "blocked" && (
        <label className="todo-field">
          Waiting for
          <input
            type="text"
            autoFocus={!todo.blockedBy}
            placeholder="A person, an answer, another task"
            value={todo.blockedBy ?? ""}
            onChange={(e) => edit({ blockedBy: e.target.value })}
          />
        </label>
      )}
      <div className="todo-field" role="group" aria-label="Steps">
        Steps
        {steps.length > 0 && (
          <ul>
            {steps.map((item) => {
              const change = (patch: Partial<typeof item>) =>
                edit({ steps: steps.map((other) => (other === item ? { ...item, ...patch } : other)) });
              return (
                <li key={item.id} data-done={item.done || undefined}>
                  <input
                    type="checkbox"
                    className="wc-check"
                    aria-label={"Done: " + item.text}
                    checked={item.done}
                    onChange={(e) => change({ done: e.target.checked })}
                  />
                  <input
                    type="text"
                    aria-label="Step"
                    value={item.text}
                    onChange={(e) => change({ text: e.target.value })}
                  />
                  <button
                    data-tip="Remove step"
                    aria-label={"Remove step: " + item.text}
                    onClick={() => edit({ steps: steps.filter((other) => other !== item) })}
                  >
                    <X />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const text = step.trim();
            if (!text) return;
            edit({ steps: [...steps, { id: crypto.randomUUID(), text, done: false }] });
            setStep("");
          }}
        >
          <Plus />
          <input
            type="text"
            aria-label="New step"
            placeholder="Add a step"
            value={step}
            onChange={(e) => setStep(e.target.value)}
          />
        </form>
      </div>
      <label className="todo-field">
        Notes
        <textarea
          rows={6}
          placeholder="Links, ideas, what done looks like"
          value={todo.notes ?? ""}
          onChange={(e) => edit({ notes: e.target.value })}
        />
      </label>
      <button className="todo-thread" onClick={agent ? openThread : startThread}>
        {agent ? <MessageSquare /> : <SquarePen />}
        {agent ? "Open thread" : "Start a thread"}
      </button>
      <div className="todo-end row">
        <span className="fill">
          {statuses[todo.status]} since {dateTime(since(todo), timeFormat)}
        </span>
        <button onClick={remove}>
          <Trash2 />
          Delete
        </button>
      </div>
    </aside>
  );
}
