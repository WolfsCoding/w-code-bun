import type { Thread } from "../../../packages/protocol";

/** The new title, unless the thread was renamed or deleted while the model was writing. */
export const titled = (title: string, from: string) => (thread: Thread) =>
  thread.title === from ? { title } : {};
export const firstMessage = (thread: Thread) =>
  thread.messages.find((message) => message.role === "user")?.text.trim();
