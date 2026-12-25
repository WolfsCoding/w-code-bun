import type { Preferences } from "../../../packages/preferences";
import type { Message } from "../../../packages/protocol";
import { saidDuring, sentMessage } from "../../../packages/protocol/sent";
import { staysInSight, toolLabel, type WorkItem } from "./toolGroups";
import { isPreparation, isUserStop, waitingForCommand } from "./work";

type ToolCalls = Preferences["toolCalls"];
export const isPending = (busy?: string) =>
  busy === "Needs approval" || busy === "Waiting for input" || busy === waitingForCommand;

/** The part of a running reply the response streaming setting lets through. */
export function streamedMessage(
  message: Message,
  busy: string | undefined,
  { streaming, toolCalls }: Pick<Preferences, "streaming" | "toolCalls">,
): Message {
  // A question often refers to the text above it.
  if (message.role !== "assistant" || !busy || isPending(busy)) return message;
  // What the user sent into the turn is theirs to see at once.
  if (streaming === "turn")
    return { ...message, text: "", workMessages: message.workMessages?.filter((item) => item.steer) };
  // Text can still turn out to be progress, so Zen holds it back until the turn ends.
  if (toolCalls === "zen") return { ...message, text: "" };
  if (streaming === "live") return message;
  const finished = (text: string) => text.slice(0, Math.max(0, text.lastIndexOf("\n\n")));
  const { text, steps = [], workMessages } = message;
  const last = workMessages?.at(-1);
  // Progress ends once the answer or another tool follows it.
  const open = last && !last.steer && !text && last.stepIndex >= steps.length;
  return {
    ...message,
    text: finished(text),
    workMessages: open
      ? [...workMessages!.slice(0, -1), { ...last, text: finished(last.text) }]
      : workMessages,
  };
}

/** The work items the tool call setting shows. */
export function shownWork(items: WorkItem[], toolCalls: ToolCalls) {
  if (toolCalls === "showAll") return items;
  if (toolCalls === "zen") return items.filter(staysInSight);
  return items.filter(
    (item) =>
      staysInSight(item) ||
      ("stepIndex" in item ? item.text : toolCalls === "hideSuccessful" && item.status !== "completed"),
  );
}

export type Moment = { busy: string; messages: Message[] };
const lastReply = ({ messages }: Moment) => messages.findLast((m) => m.role === "assistant");

/** What a screen reader hears when the open thread moves from one moment to the next. */
export function announce(before: Moment, now: Moment, mode: Preferences["announcements"]) {
  const spoken: string[] = [];
  if (!before.busy && now.busy) spoken.push("Agent started working.");
  const reply = lastReply(now);
  const earlier = lastReply(before);
  const old = earlier && earlier.turnId === reply?.turnId ? earlier : undefined;
  if (mode !== "status" && reply && (before.busy || now.busy)) {
    const done = (message?: Message) => {
      const { text = "", steps = [] } = message ?? {};
      const said = saidDuring(message ?? {});
      return said.filter(
        (item, i) =>
          !item.steer && (item.sent || i < said.length - 1 || text || item.stepIndex < steps.length),
      );
    };
    const heard = done(old).length;
    spoken.push(
      ...done(reply)
        .slice(heard)
        .map((item) => item.text),
    );
  }
  if (mode === "everything" && reply) {
    const settled = (message?: Message) =>
      (message?.steps ?? []).filter(
        (step) => step.status !== "running" && !isPreparation(step) && !sentMessage(step),
      );
    const heard = new Set(settled(old).map((step) => step.id));
    for (const step of settled(reply)) {
      if (heard.has(step.id)) continue;
      const { verb, detail } = toolLabel(step);
      spoken.push(verb + " " + detail);
    }
  }
  if (isPending(now.busy) && now.busy !== before.busy) spoken.push(now.busy + ".");
  if (before.busy && !now.busy) {
    const last = now.messages.at(-1);
    if (last?.role !== "error") spoken.push("Agent finished. " + (reply?.text ?? ""));
    else spoken.push(isUserStop(last) ? "Agent stopped." : "Agent failed. " + last.text);
  }
  return spoken.map((text) => text.trim()).filter(Boolean);
}
