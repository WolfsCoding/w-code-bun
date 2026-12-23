import type { SubagentWork, ToolStep } from "./activity";
import type { AgentEvent, Subagent } from "./provider";

type Entry = {
  /** The tool call that started it. */
  call?: ToolStep;
  status: ToolStep["status"];
  about: SubagentWork;
  /** What it said last, which is its result unless it reports one. */
  said?: string;
};

// Every change is saved with the turn, so what is kept of an agent stays small.
const maxSteps = 20;
const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) + "…" : text);
const titleOf = (task = "") => clip(task.trim().split("\n")[0], 100) || "Subagent";

/**
 * Follows the agents that a run's agent starts by itself. What one does is kept with the tool call
 * that started it. `send` gets every event of the run, and that call again when its agent uses a
 * tool or ends.
 */
export function subagentTracker(send: (event: AgentEvent) => void) {
  // An agent's own agents count as its work, so several IDs can lead to one entry.
  const byAgent = new Map<string, Entry>();
  const byCall = new Map<string, Entry>();
  const calls = new Map<string, ToolStep>();
  const find = (id: string) => byAgent.get(id) ?? byCall.get(id);
  const shown = (call: ToolStep, { status, about }: Entry): ToolStep => ({
    ...call,
    status,
    output: undefined,
    subagent: { ...about, steps: about.steps.slice() },
  });
  const publish = (entry: Entry) =>
    entry.call && send({ type: "tool", value: shown(entry.call, entry) });
  function finish(entry: Entry, status: ToolStep["status"], result = entry.said) {
    if (entry.status !== "running") return;
    entry.status = status;
    entry.about.finished = Date.now();
    if (result) entry.about.result = clip(result, 8000);
  }

  function agent({ id, step, parent, name, task, status, report }: Subagent) {
    const owner = parent === undefined ? undefined : find(parent);
    if (owner) {
      byAgent.set(id, owner);
      if (step) byCall.set(step, owner);
      return;
    }
    const entry: Entry = byAgent.get(id) ?? {
      status: "running",
      about: { title: "", started: Date.now(), steps: [] },
    };
    byAgent.set(id, entry);
    if (step) {
      byCall.set(step, entry);
      entry.call ??= calls.get(step);
    }
    // Claude's call has a short description. Codex's has the task itself.
    entry.about.title = titleOf(entry.call?.detail ?? task);
    if (name) entry.about.kind = name;
    if (status === "running") {
      // Codex can give an agent that ended a further task.
      entry.status = status;
      delete entry.about.finished;
    } else finish(entry, status, report);
    publish(entry);
  }

  function work({ id, name, status, detail }: ToolStep, entry: Entry) {
    const { steps } = entry.about;
    const index = steps.findIndex((item) => item.id === id);
    if (index >= 0) steps[index] = { ...steps[index], status };
    else steps.push({ id, name, status, ...(detail && { detail: clip(detail, 120) }) });
    if (steps.length > maxSteps) steps.shift();
    publish(entry);
  }

  return (event: AgentEvent) => {
    if (event.type === "subagentText") {
      const entry = find(event.agent);
      if (entry) entry.said = event.value;
    }
    if (event.type !== "tool") {
      send(event);
      if (event.type === "subagent") agent(event.value);
      return;
    }
    const { value: call } = event;
    if (call.agent) {
      send(event);
      const entry = find(call.agent);
      if (entry) work(call, entry);
      return;
    }
    calls.set(call.id, call);
    const entry = byCall.get(call.id);
    if (!entry) return send(event);
    entry.call = call;
    if (call.status === "failed") finish(entry, "failed", call.output);
    send({ type: "tool", value: shown(call, entry) });
  };
}
