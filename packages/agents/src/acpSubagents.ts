import type { ToolStep } from "./activity";
import type { Emit, Subagent } from "./provider";

type Json = Record<string, unknown>;
/** What an update says about subagents. Many agents have a way of their own. */
export type SubagentHints = {
  _meta?: unknown;
  /** The tool's own name, which few agents send. */
  name?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  sessionId?: string;
  title?: string | null;
  description?: string | null;
  state?: unknown;
};
const isRecord = (value: unknown): value is Json => !!value && typeof value === "object";
const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

function kiroTask({ _meta }: SubagentHints) {
  const kiro = isRecord(_meta) && isRecord(_meta.kiro) ? _meta.kiro : {};
  const id = text(kiro.agentSubtaskId);
  return id ? { id, starts: kiro.kind === "agent-subtask" } : undefined;
}
/** fx cuts each result after 199 bytes, so the JSON around an answer can miss its end. */
function fxAnswer(output = "") {
  const found = /^\{"ok":(true|false),"result":"((?:[^"\\]|\\.)*)/.exec(output);
  if (!found) return { ok: true, report: output };
  const cut = output[found[0].length] === '"' ? "" : "…";
  try {
    return { ok: found[1] === "true", report: JSON.parse(`"${found[2]}"`) + cut };
  } catch {
    return { ok: found[1] === "true", report: found[2] + cut };
  }
}
/** The session of a subagent that Grok started without waiting for it. */
const grokSession = ({ output = "" }: ToolStep) =>
  /subagent started in background/i.test(output)
    ? /(?:agent id|subagent_id):\s*([0-9a-f-]{36})/i.exec(output)?.[1]
    : undefined;

/** The subagent a tool call of the thread's agent starts. */
function startedBy(call: SubagentHints, { id, status, output }: ToolStep): Subagent | undefined {
  const input = isRecord(call.rawInput) ? call.rawInput : {};
  const kiro = kiroTask(call);
  const base = { step: id, status };
  if (kiro?.starts) {
    const report = text(call.rawOutput) ?? output;
    return {
      ...{ ...base, id: kiro.id, name: text(input.name), task: text(input.prompt) },
      ...(report && { report }),
    };
  }
  // OpenCode 1 waits for its subagents and tells about them only here.
  if (text(input.subagent_type))
    return {
      ...{ ...base, id, name: text(input.subagent_type), task: text(input.prompt) },
      ...(status !== "running" && output && { report: output }),
    };
  if (call.name === "subagent") {
    // Version 0.0.14 wraps the arguments once more.
    const { task, agent, message } = isRecord(input.request) ? input.request : input;
    const { ok, report } = fxAnswer(output);
    return {
      ...{ ...base, id, name: text(agent), task: text(task) ?? text(message) },
      ...(status === "completed" && !ok && { status: "failed" }),
      ...(status !== "running" && report && { report }),
    };
  }
}

/** The session behind a subagent call of OpenCode 2, empty until the call says which one. */
function openCodeSession({ name, rawInput, rawOutput }: SubagentHints) {
  if (name !== "subagent" || !isRecord(rawInput) || !text(rawInput.prompt)) return;
  const about = isRecord(rawOutput) && isRecord(rawOutput.metadata) ? rawOutput.metadata : {};
  return text(about.sessionID) ?? "";
}

/** Sorts what the agents of an ACP agent do from what it does itself, and passes both on. */
export function acpSubagents(emit: Emit) {
  const sessions = new Map<string, Subagent>();
  const said = new Map<string, { message?: string; text: string }>();
  /** Sends the message a subagent finished. */
  function flush(agent: string) {
    const value = said.get(agent)?.text.trim();
    said.delete(agent);
    if (value) emit({ type: "subagentText", agent, value });
  }
  return {
    /** The subagent an update of this session comes from, or nothing for the thread's own agent. */
    from(update: SubagentHints, session?: string) {
      const kiro = kiroTask(update);
      if (kiro) return kiro.starts ? undefined : kiro.id;
      const child = isRecord(update._meta) && update._meta["opencode/child-session"];
      if (isRecord(child)) return text(child.id);
      if (session !== undefined) return sessions.get(session)?.id;
    },
    say(agent: string, chunk: string, message?: string) {
      if (said.has(agent) && message !== undefined && said.get(agent)?.message !== message) flush(agent);
      said.set(agent, { message, text: (said.get(agent)?.text ?? "") + chunk });
    },
    step(step: ToolStep, call: SubagentHints, agent?: string) {
      if (agent) {
        flush(agent);
        return emit({ type: "tool", value: { ...step, agent } });
      }
      const session = openCodeSession(call);
      // The session it opened tells more, and stands for this call.
      if (session !== undefined && (step.status === "running" || sessions.has(session))) return;
      const started = startedBy(call, step);
      if (!started) return emit({ type: "tool", value: step });
      if (started.status !== "running") flush(started.id);
      const later = grokSession(step);
      if (later) {
        started.status = step.status = "running";
        delete started.report;
        sessions.set(later, started);
      }
      emit({ type: "tool", value: { ...step, ...(started.task && { detail: started.task }) } });
      emit({ type: "subagent", value: started });
    },
    /** The `subagent_update` of ACP, which has a session for each subagent and no call for it. */
    changed({ sessionId: id, title, description, state }: SubagentHints, session?: string) {
      if (!id) return;
      const { state: now, stopReason, error, report: said } = isRecord(state) ? state : {};
      const before = sessions.get(id);
      // An agent that waited for its subagent has shown the end of it already.
      if (!before && now === "idle") return;
      const known: Subagent = before ?? {
        ...{ id, step: "agent-" + id, status: "running" },
        ...(session !== undefined && sessions.has(session) && { parent: session }),
      };
      const task = title ?? description ?? known.task;
      const report = isRecord(error) ? text(error.message) : text(said);
      const next: Subagent = {
        ...known,
        ...(task && { task }),
        ...(typeof now === "string" && {
          status:
            now === "running" || now === "requires_action"
              ? "running"
              : stopReason === "cancelled" || now === "unknown"
                ? "interrupted"
                : stopReason && stopReason !== "end_turn"
                  ? "failed"
                  : "completed",
        }),
        ...(report && { report }),
      };
      sessions.set(id, next);
      if (next.status !== "running") flush(next.id);
      const step = known.step!;
      if (!known.parent && !before)
        emit({ type: "tool", value: { id: step, name: "Subagent", status: "running", detail: task } });
      emit({ type: "subagent", value: next });
    },
  };
}
