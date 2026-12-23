import type { Thread, Todo } from "../../../packages/protocol";
import { isUserStop } from "../chat/work";

export type Status = Todo["status"];
export const statuses = {
  doing: "In progress",
  open: "Up next",
  blocked: "Blocked",
  review: "In review",
  done: "Done",
} as const satisfies Record<Status, string>;
export const priorities = { high: "High", medium: "Medium", low: "Low" } as const;

export const titleOf = (todo: Todo) => todo.title.trim() || "Untitled";
/** When the todo got the status it has now. */
export const since = (todo: Todo) => todo.movedAt ?? todo.createdAt;

export const edited = (
  todos: readonly Todo[],
  id: string,
  patch: Partial<Omit<Todo, "id" | "status" | "movedAt">>,
) => todos.map((todo) => (todo.id === id ? { ...todo, ...patch } : todo));

/**
 * Puts a todo in front of `before`, or at the end of its new status. The array holds the order of
 * every status, and the todo done last comes first.
 */
export function moved(
  todos: readonly Todo[],
  id: string,
  status: Status,
  before?: string,
  now = Date.now(),
) {
  const todo = todos.find((item) => item.id === id);
  if (!todo || before === id) return [...todos];
  const next = { ...todo };
  if (status !== todo.status) {
    next.status = status;
    next.movedAt = now;
    delete next.blockedBy;
  }
  const rest = todos.filter((item) => item !== todo);
  const index = rest.findIndex((item) => item.id === before);
  rest.splice(index >= 0 ? index : status === "done" ? 0 : rest.length, 0, next);
  return rest;
}

/** What the thread started from a todo is doing. */
export function agentOf(thread: Thread, busy?: string) {
  if (busy === "Needs approval") return { state: "approval", text: "Needs your approval" } as const;
  if (busy === "Waiting for input") return { state: "input", text: "Has a question for you" } as const;
  if (busy) return { state: "working", text: "Agent is working" } as const;
  const last = thread.messages.at(-1);
  if (!last) return { state: "idle", text: "Message not sent yet" } as const;
  if (last.role !== "error") return { state: "finished", text: "Agent finished" } as const;
  return isUserStop(last)
    ? ({ state: "idle", text: "You stopped the agent" } as const)
    : ({ state: "failed", text: "Agent failed" } as const);
}
export type Agent = ReturnType<typeof agentOf>;

/** Whether the todo stands still until the user does something. */
export function needsYou({ status }: Todo, agent?: Agent) {
  if (!agent || status === "done") return false;
  if (agent.state === "approval" || agent.state === "input") return true;
  return status === "doing" && (agent.state === "finished" || agent.state === "failed");
}

/** The first message of a thread started from a todo. */
export function promptOf(todo: Todo) {
  const steps = (todo.steps ?? []).filter((step) => !step.done).map((step) => "- " + step.text);
  return [titleOf(todo), todo.notes?.trim(), steps.join("\n")].filter(Boolean).join("\n\n");
}
