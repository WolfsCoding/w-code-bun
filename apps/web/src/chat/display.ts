import type { Preferences } from "@w-code/preferences";
import type { Message } from "@w-code/contracts";
import { saidDuring, sentMessage } from "@w-code/contracts/sent";
import { finishedText } from "./reply/blocks";
import { staysInSight, toolLabel, type WorkItem } from "./toolGroups";
import { isPreparation, isUserStop, waitingForCommand } from "./work";

type ToolCalls = Preferences["toolCalls"];
export const isPending = (busy?: string) =>
  busy === "Needs approval" || busy === "Waiting for input" || busy === waitingForCommand;

/** The text of a running reply that can still grow. */
export function openText({ text, steps = [], workMessages, answerWorkIndex }: Message) {
  if (text && answerWorkIndex === undefined) return text;
  const last = workMessages?.at(-1);
  return last && !last.steer && last.stepIndex >= steps.length ? last.text : "";
}

/**
 * The part of a running reply the response streaming setting lets through. `shown` is the open text
 * of it that is already on screen.
 */
export function streamedMessage(
  message: Message,
  busy: string | undefined,
  { streaming, toolCalls }: Pick<Preferences, "streaming" | "toolCalls">,
  shown = "",
): Message {
  // A question often refers to the text above it.
  if (message.role !== "assistant" || !busy || isPending(busy)) return message;
  // What the user sent into the turn is theirs to see at once.
  if (streaming === "turn")
    return { ...message, text: "", workMessages: message.workMessages?.filter((item) => item.steer) };
  // Text can still turn out to be progress, so Zen holds it back until the turn ends.
  if (toolCalls === "zen") return { ...message, text: "" };
  // The agent went on to something else, so what it wrote is all there is for now.
  if (streaming === "live" || busy !== "Streaming…") return message;
  const whole = openText(message);
  const finished = finishedText(whole);
  const text = shown.length > finished.length && whole.startsWith(shown) ? shown : finished;
  const { workMessages, answerWorkIndex } = message;
  if (!whole) return message;
  if (message.text && answerWorkIndex === undefined) return { ...message, text };
  const before = workMessages!.slice(0, -1);
  const last = workMessages!.at(-1)!;
  return { ...message, workMessages: text ? [...before, { ...last, text }] : before };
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
