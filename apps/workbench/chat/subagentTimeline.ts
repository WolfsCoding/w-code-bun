import type { AgentEvent, ToolStep } from "../../../packages/agents";
import { subagentTracker } from "../../../packages/agents/subagents";
import type { Message, WireEvent } from "../../../packages/protocol";
import { appendReplyText } from "../../../packages/protocol/transcript";

export type SubagentEvent = Extract<AgentEvent, { type: "tool" | "subagent" | "subagentText" }>;
/** Whether an event of a turn is about its subagents. The rest is the thread's own. */
export const isSubagentEvent = (event: WireEvent): event is SubagentEvent =>
  event.type === "subagent" ||
  event.type === "subagentText" ||
  (event.type === "tool" && !!event.value.agent);

/** What the agent said and did, by the events of the turn it worked in. */
function replyOf(events: SubagentEvent[], id: string, reply: Message) {
  const say = (value: string) =>
    Object.assign(reply, appendReplyText(reply, { type: "text", value, startsMessage: true }));
  // The agents it started show in its steps, like those of the thread's own agent.
  const track = subagentTracker((event) => {
    if (event.type !== "tool" || event.value.agent) return;
    const steps = reply.steps!;
    const at = steps.findIndex((step) => step.id === event.value.id);
    if (at < 0) steps.push(event.value);
    else steps[at] = event.value;
  });
  for (const event of events) {
    if (event.type === "subagentText") {
      if (event.agent === id) say(event.value);
      else track(event);
    } else if (event.type === "tool") {
      const { agent, ...step } = event.value;
      track(agent === id ? { type: "tool", value: step } : event);
    } else if (event.value.id !== id) {
      const { parent, ...child } = event.value;
      track(parent === id ? { type: "subagent", value: child } : event);
    }
  }
  return say;
}

/** What the agent that `call` started was asked and did, as the messages of a thread. */
export function subagentMessages(
  events: SubagentEvent[],
  call: ToolStep,
  { turnId, createdAt }: Pick<Message, "turnId" | "createdAt">,
): Message[] {
  const { title, steps, result, finished } = call.subagent!;
  const about = events
    .flatMap((event) => (event.type === "subagent" ? event.value : []))
    .findLast((agent) => agent.step === call.id);
  const messages: Message[] = [{ role: "user", text: about?.task ?? title, turnId, createdAt }];
  const reply: Message = { role: "assistant", text: "", turnId, createdAt, steps: [] };
  messages.push(reply);
  let say = (text: string) => Object.assign(reply, { text });
  if (about) say = replyOf(events, about.id, reply);
  // Until its events are there, the thread knows its latest steps.
  else reply.steps = steps;
  if (call.status === "running") return messages;
  reply.finishedAt = finished;
  reply.steps = reply.steps!.map((step) =>
    step.status === "running" ? { ...step, status: "interrupted" } : step,
  );
  const report = about?.report ?? result;
  // What Claude Code reports of an agent repeats its last message, with notes after it.
  const news = report && !(reply.text && report.includes(reply.text)) ? report : undefined;
  if (call.status === "completed") {
    if (news) say(news);
  } else {
    const stoppedByUser = call.status === "interrupted";
    const text = stoppedByUser ? "Stopped" : (news ?? "The subagent failed");
    messages.push({ role: "error", text, turnId, createdAt: finished, stoppedByUser });
  }
  return messages;
}
