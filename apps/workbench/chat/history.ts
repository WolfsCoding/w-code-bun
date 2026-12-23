import type { Message } from "../../../packages/protocol";

/** A recalled prompt. `text` tells whether the message box still holds it unchanged. */
export type Recalled = { index: number; text: string };

/** What the user wrote in a thread, oldest first. The same text twice in a row counts once. */
export function sentPrompts(messages: Message[]) {
  const texts = messages.flatMap((message) =>
    message.role === "user"
      ? [message.text]
      : (message.workMessages?.flatMap((item) => (item.steer ? [item.text] : [])) ?? []),
  );
  return texts.map((text) => text.trim()).filter((text, i, all) => text && text !== all[i - 1]);
}

/**
 * The prompt that ArrowUp (-1) or ArrowDown (1) puts into the message box. Nothing when the key
 * should move the cursor, since the box holds a draft. After the last prompt it is empty again.
 */
export function recall(
  prompts: string[],
  by: -1 | 1,
  draft: string,
  current?: Recalled,
): Recalled | undefined {
  const browsing = current?.text === draft && prompts[current.index] === draft;
  if (!browsing && (draft || by === 1)) return;
  const index = (browsing ? current.index : prompts.length) + by;
  if (index < 0 || (!browsing && !prompts.length)) return;
  return { index, text: prompts[index] ?? "" };
}
