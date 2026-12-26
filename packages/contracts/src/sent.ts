import type { ToolStep } from "@w-code/agents";
import type { Message } from ".";

export const sendToUserName = "send_to_user";
/** Escaped as JSON it still fits what is kept of a tool's output. */
export const maxSent = 4000;

/** What the agent put in the conversation with `send_to_user`. It is shown in place of the call. */
export function sentMessage({ name, status, output, agent }: ToolStep): string | undefined {
  if (status !== "completed" || !output || agent || name.split("__").at(-1) !== sendToUserName) return;
  try {
    const sent = JSON.parse(output)?.sentMessage;
    return typeof sent === "string" && sent.trim() ? sent.slice(0, maxSent) : undefined;
  } catch {
    return;
  }
}

type Said = NonNullable<Message["workMessages"]>[number] & { sent?: true };

/** What the agent sent, with the place of each in the turn. */
export const sentDuring = (steps: ToolStep[]) =>
  steps.flatMap((step, i) => {
    const text = sentMessage(step);
    return text ? [{ stepIndex: i + 1, text }] : [];
  });

/** The work messages of a turn along with what the agent sent, in order. */
export function saidDuring({
  steps,
  sent = [],
  workMessages = [],
}: Pick<Message, "steps" | "sent" | "workMessages">): Said[] {
  const own = (steps ? sentDuring(steps) : sent).map<Said>((item) => ({ ...item, sent: true }));
  if (!own.length) return workMessages;
  return [...workMessages, ...own].sort((a, b) => a.stepIndex - b.stepIndex);
}
