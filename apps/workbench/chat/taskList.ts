import type { AgentTask } from "../../../packages/agents";
import type { Thread } from "../../../packages/protocol";

/** The task list of the latest turn, how much of it is done and what to say about the rest. */
export function taskList({ messages }: Pick<Thread, "messages">, busy: boolean) {
  const last = messages.findLast(({ role }) => role !== "error");
  const listed = (last?.role === "assistant" && last.tasks) || [];
  // An agent that stopped works on nothing, whatever its list last said.
  const tasks = busy
    ? listed
    : listed.map((task): AgentTask =>
        task.status === "running" ? { ...task, status: "pending" } : task,
      );
  const done = tasks.filter(({ status }) => status === "completed").length;
  const next =
    tasks.find(({ status }) => status === "running") ?? tasks.find(({ status }) => status === "pending");
  return { tasks, done, note: next?.text ?? "All done" };
}
