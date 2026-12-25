import type { Thread } from "../../../packages/protocol";
import { attachedNames } from "../../../packages/protocol/transcript";

/** The new title, unless the thread was renamed or deleted while the model was writing. */
export const titled = (title: string, from: string) => (thread: Thread) =>
  thread.title === from ? { title } : {};
export function firstMessage(thread: Thread) {
  const first = thread.messages.find((message) => message.role === "user");
  return first?.text.trim() || attachedNames(first?.attachments) || undefined;
}
