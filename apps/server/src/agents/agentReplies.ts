import { Context, Deferred, Effect, Exit, Layer } from "effect";
import type { AgentRequest, AgentReply, AgentEvent } from "@w-code/agents";
import { answeredStep, withFiles } from "./answers";
import type { Remembered } from "./approvals";

function makeReplies(signal: AbortSignal, emit: (event: AgentEvent) => void, remembered?: Remembered) {
  const pending = new Map<string, { request: AgentRequest; answer: Deferred.Deferred<AgentReply> }>();
  let closing = false;
  function respond(id: string, reply: AgentReply) {
    const waiting = pending.get(id);
    if (!waiting || typeof reply?.allow !== "boolean") return false;
    pending.delete(id);
    Deferred.doneUnsafe(waiting.answer, Exit.succeed(withFiles(reply)));
    // A turn that ends leaves its question without an answer, which is not the user's.
    if (waiting.request.questions && !closing)
      emit({ type: "tool", value: answeredStep(waiting.request, reply) });
    emit({ type: "resolved", value: id });
    if (!reply.allow || !reply.remember || !remembered) return true;
    remembered.keep(waiting.request, reply.remember);
    for (const [other, { request }] of pending)
      if (remembered.covers(request)) respond(other, { allow: true });
    return true;
  }
  function close() {
    signal.removeEventListener("abort", close);
    closing = true;
    for (const id of pending.keys()) respond(id, { allow: false });
  }
  signal.addEventListener("abort", close, { once: true });
  const ask = Effect.fn("AgentReplies.ask")(function* (request: AgentRequest) {
    if (closing || signal.aborted || pending.has(request.id)) return { allow: false };
    if (remembered?.covers(request)) return { allow: true };
    const answer = yield* Deferred.make<AgentReply>();
    pending.set(request.id, { request, answer });
    return yield* Effect.sync(() => {
      const { grant, ...value } = request;
      emit({ type: request.questions || request.secret ? "input" : "approval", value });
    }).pipe(
      Effect.andThen(Deferred.await(answer)),
      Effect.ensuring(
        Effect.sync(() => {
          if (pending.get(request.id)?.answer === answer) {
            pending.delete(request.id);
            emit({ type: "resolved", value: request.id });
          }
        }),
      ),
    );
  });
  return {
    respond,
    /** Answers a request for secrets with what `save` returns for each, never with a value. */
    respondSecret(id: string, values: Record<string, unknown>, save: (value: unknown) => string) {
      const names = pending.get(id)?.request.secret?.names;
      if (!names) return false;
      const answers = Object.fromEntries(names.map((name) => [name, save(values[name])]));
      return respond(id, { allow: true, answers });
    },
    close,
    /** The cards that wait for the user. */
    pending: () => [...pending.values()].map(({ request }) => request),
    /** Whether a card waits for the user. */
    waiting: () => pending.size > 0,
    ask,
  };
}

export class AgentReplies extends Context.Service<AgentReplies, ReturnType<typeof makeReplies>>()(
  "w-code/AgentReplies",
) {}
export const agentRepliesLayer = (...args: Parameters<typeof makeReplies>) =>
  Layer.effect(
    AgentReplies,
    Effect.acquireRelease(
      Effect.sync(() => makeReplies(...args)),
      (replies) => Effect.sync(replies.close),
    ),
  );

export function createReplies(...args: Parameters<typeof makeReplies>) {
  const replies = makeReplies(...args);
  return {
    ...replies,
    ask: (request: AgentRequest, signal?: AbortSignal) =>
      Effect.runPromise(replies.ask(request), { signal }),
  };
}
