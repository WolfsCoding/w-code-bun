import type { AgentRequest, AgentReply, AgentEvent } from "../../agents";

export function createReplies(signal: AbortSignal, emit: (event: AgentEvent) => void) {
  const pending = new Map<string, { request: AgentRequest; accept: (reply: AgentReply) => void }>();
  function respond(id: string, reply: AgentReply) {
    const waiting = pending.get(id);
    if (!waiting || typeof reply?.allow !== "boolean") return false;
    pending.delete(id);
    waiting.accept(reply);
    emit({ type: "resolved", value: id });
    return true;
  }
  function close() {
    for (const id of pending.keys()) respond(id, { allow: false });
  }
  signal.addEventListener("abort", close, { once: true });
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
    ask(request: AgentRequest): Promise<AgentReply> {
      if (signal.aborted || pending.has(request.id)) return Promise.resolve({ allow: false });
      return new Promise((accept) => {
        pending.set(request.id, { request, accept });
        emit({ type: request.questions || request.secret ? "input" : "approval", value: request });
      });
    },
  };
}
