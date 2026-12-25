import type { ToolStep } from "../../../../packages/agents";
import type { Message } from "../../../../packages/protocol";
import { saidDuring, sentMessage } from "../../../../packages/protocol/sent";
import { isPreparation } from "../../../../packages/protocol/transcript";
import { commandText } from "../../../workbench/chat/work";

export type Piece = { steps: ToolStep[] } | { text: string; steer?: true };

/** What happened before the answer, in order. Tools that ran one after another are one piece. */
export function piecesOf(message: Message): Piece[] {
  const { steps = [] } = message;
  const pieces: Piece[] = [];
  let next = 0;
  const take = (end: number) => {
    const some = steps
      .slice(next, end)
      .filter((step) => (!isPreparation(step) || step.status === "failed") && !sentMessage(step));
    if (some.length) pieces.push({ steps: some });
    next = Math.max(next, end);
  };
  for (const { stepIndex, text, steer } of saidDuring(message)) {
    take(stepIndex);
    if (text.trim()) pieces.push(steer ? { text, steer } : { text });
  }
  take(steps.length);
  return pieces;
}
export function stepText({ name, detail, status, changes }: ToolStep) {
  const failed = status === "failed" ? "Failed: " : "";
  if (["Command", "Bash", "PowerShell"].includes(name)) return failed + commandText(detail || name);
  const paths = changes?.map(({ path }) => path).join(", ");
  return failed + [name, detail || paths].filter(Boolean).join(" ");
}
