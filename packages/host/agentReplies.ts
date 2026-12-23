import type { AgentRequest, AgentReply, AgentEvent } from "../agents";

export function createReplies(signal: AbortSignal, emit: (event: AgentEvent) => void) {
  const pending = new Map<string, (reply: AgentReply) => void>();
  function respond(id: string, reply: AgentReply) {
    const accept = pending.get(id);
    if (!accept || typeof reply?.allow !== "boolean") return false;
    pending.delete(id);
    accept(reply);
    emit({ type: "resolved", value: id });
    return true;
  }
  function close() {
    for (const id of pending.keys()) respond(id, { allow: false });
  }
  signal.addEventListener("abort", close, { once: true });
  return {
    respond,
    close,
    /** Whether a card waits for the user. */
    waiting: () => pending.size > 0,
    ask(request: AgentRequest): Promise<AgentReply> {
      if (signal.aborted || pending.has(request.id)) return Promise.resolve({ allow: false });
      return new Promise((resolve) => {
        pending.set(request.id, resolve);
        emit({ type: request.questions ? "input" : "approval", value: request });
      });
    },
  };
}
