import { accountId, type AccountRef } from "../../../packages/agents/accounts";
import type { Message, Thread } from "../../../packages/protocol";

export type Ran = NonNullable<Message["ran"]>;

const lastTurn = (thread: Thread) => thread.messages.findLast((message) => message.turnId)?.turnId;

/**
 * What picking a model of an account does to the thread's session. A session belongs to the
 * account that started it. Going back before anything was sent takes it up again.
 */
export function switchTo(thread: Thread, to: AccountRef): Partial<Thread> {
  if (accountId(to) === accountId(thread)) return {};
  const { provider, account, sessionId, forkSession, resumeSessionAt } = thread;
  const turn = lastTurn(thread);
  const left = sessionId
    ? { provider, account, sessionId, forkSession, resumeSessionAt, turn }
    : thread.left;
  const back = left && left.turn === turn && accountId(left) === accountId(to) ? left : undefined;
  return {
    sessionId: back?.sessionId,
    forkSession: back?.forkSession,
    resumeSessionAt: back?.resumeSessionAt,
    left: back ? undefined : left,
  };
}

/**
 * Where the conversation was handed to another account, by the index of the message that did it,
 * with what ran before. `pending` is what the next message hands it over from.
 */
export function handoffs(thread: Thread) {
  const at = new Map<number, Ran>();
  let last: Ran | undefined;
  thread.messages.forEach(({ ran, fresh }, index) => {
    if (!ran) return;
    if (last && !fresh && accountId(last) !== accountId(ran)) at.set(index, last);
    last = ran;
  });
  const pending = last && !thread.fresh && accountId(last) !== accountId(thread) ? last : undefined;
  return { at, pending };
}
