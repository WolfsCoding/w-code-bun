import { claudeStep, type Subagent, type ToolStep } from "./activity";

type Block = Parameters<typeof claudeStep>[0] & { text?: string };
type Status = ToolStep["status"];
type Frame = {
  type?: string;
  subtype?: string;
  parent_tool_use_id?: string | null;
  message?: { content?: Block[] };
  tool_use_id?: string;
  is_backgrounded?: boolean;
  status?: string;
  summary?: string;
  item?: {
    id?: string;
    type?: string;
    tool?: string;
    prompt?: string | null;
    receiver_thread_ids?: string[];
    agents_states?: Record<string, { status?: string; message?: string | null }>;
  };
};
type Entry = {
  /** The tool call that started it, as the provider's parser reads it. */
  call?: ToolStep;
  status: Status;
  /** Its call returns at once, and its end is reported later. */
  background: boolean;
  about: Subagent;
  /** What it said last, which is its result once it ends. */
  said?: string;
  open: Map<string, ToolStep>;
};
type Redact = (text: string) => string;

// Every change is saved with the turn, so what is kept of an agent stays small.
const maxSteps = 20;
const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) + "…" : text);
const ends: Record<string, Status> = {
  completed: "completed",
  failed: "failed",
  errored: "failed",
  not_found: "failed",
  stopped: "interrupted",
  killed: "interrupted",
  interrupted: "interrupted",
  shutdown: "interrupted",
};
const startsAgent = (name?: string) => name === "Agent" || name === "Task";

/**
 * Follows the agents Claude Code and Codex start by themselves. What one does is kept with the
 * tool call that started it and stays out of the conversation. `emit` gets that call again when
 * its agent uses a tool or ends.
 */
export function subagentTracker(emit: (step: ToolStep) => void) {
  // An agent's own agents count as its work, so several calls can lead to one entry.
  const byCall = new Map<string, Entry>();
  const byThread = new Map<string, Entry>();
  function add(id: string, title: string, kind?: string) {
    const about: Subagent = {
      title: clip(title.trim().split("\n")[0], 100) || "Subagent",
      ...(kind ? { kind } : {}),
      started: Date.now(),
      steps: [],
    };
    const entry: Entry = { status: "running", background: false, about, open: new Map() };
    byCall.set(id, entry);
    return entry;
  }
  const shown = (call: ToolStep, { status, about }: Entry): ToolStep => ({
    ...call,
    status,
    output: undefined,
    subagent: { ...about, steps: about.steps.slice() },
  });
  const publish = (entry: Entry) => entry.call && emit(shown(entry.call, entry));
  function finish(entry: Entry, status: Status, result = entry.said) {
    if (entry.status !== "running") return;
    entry.status = status;
    entry.about.finished = Date.now();
    if (result) entry.about.result = clip(result, 8000);
  }

  function claude(frame: Frame, redact: Redact) {
    const blocks = Array.isArray(frame.message?.content) ? frame.message.content : [];
    if (frame.parent_tool_use_id) {
      const entry = byCall.get(frame.parent_tool_use_id);
      if (!entry) return true;
      const { steps } = entry.about;
      for (const block of blocks) {
        if (frame.type === "assistant" && block.type === "text" && block.text)
          entry.said = redact(block.text);
        const step = claudeStep(block, entry.open);
        if (!step) continue;
        const { id, name, status, detail } = step;
        if (status !== "running") {
          const index = steps.findIndex((item) => item.id === id);
          if (index >= 0) steps[index] = { ...steps[index], status };
          continue;
        }
        if (startsAgent(name)) byCall.set(id, entry);
        steps.push({ id, name, status, ...(detail && { detail: clip(redact(detail), 120) }) });
        if (steps.length > maxSteps) steps.shift();
        publish(entry);
      }
      return true;
    }
    if (frame.type === "assistant")
      for (const { type, name, id, input } of blocks)
        if (type === "tool_use" && id && startsAgent(name)) {
          const { description, prompt, subagent_type: kind } = input ?? {};
          const title = typeof description === "string" ? description : prompt;
          add(
            id,
            typeof title === "string" ? redact(title) : "",
            typeof kind === "string" ? kind : undefined,
          );
        }
    const entry = frame.type === "system" && byCall.get(frame.tool_use_id ?? "");
    // An agent inside another one ends without ending the one shown.
    if (!entry || entry.call?.id !== frame.tool_use_id) return false;
    if (frame.subtype === "task_started") entry.background = !!frame.is_backgrounded;
    if (frame.subtype === "task_notification") {
      finish(entry, ends[frame.status ?? ""] ?? "completed", entry.said ?? redact(frame.summary ?? ""));
      publish(entry);
    }
    return false;
  }
  // Codex tells how its agents are when it waits for them. It does not report their work.
  function codex(item: NonNullable<Frame["item"]>, redact: Redact) {
    if (item.tool === "spawn_agent" && item.id) {
      const entry = byCall.get(item.id) ?? add(item.id, redact(item.prompt ?? ""));
      entry.background = true;
      for (const thread of item.receiver_thread_ids ?? []) byThread.set(thread, entry);
    }
    for (const [thread, { status, message }] of Object.entries(item.agents_states ?? {})) {
      const entry = byThread.get(thread);
      const end = ends[status ?? ""];
      if (!entry || !end || entry.status !== "running") continue;
      finish(entry, end, redact(message ?? ""));
      publish(entry);
    }
    return false;
  }

  return {
    /** Reads a line of the CLI before its parser does. True when it belongs to a subagent. */
    frame(raw: object, redact: Redact): boolean {
      const frame = raw as Frame;
      return frame.item?.type === "collab_tool_call" ? codex(frame.item, redact) : claude(frame, redact);
    },
    /** Adds what is known about the agent to the tool call that started it. */
    step(call: ToolStep): ToolStep {
      const entry = byCall.get(call.id);
      if (!entry) return call;
      entry.call = call;
      if (call.status === "failed" || (call.status !== "running" && !entry.background))
        finish(entry, call.status, call.output);
      return shown(call, entry);
    },
  };
}
