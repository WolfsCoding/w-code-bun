import { runAgentWith, type AgentEvent, type Launch, type RunInput } from "@w-code/agents";

type Preparation = {
  source: string;
  identity: string;
  stop: AbortController;
  ready?: string;
};

/** Claude's compact command works on a fork. A new turn never waits for it or edits the original. */
export function claudeCompactions(run = runAgentWith) {
  const pending = new Map<string, Preparation>();
  const work = new Set<Promise<void>>();
  function clear() {
    for (const item of pending.values()) item.stop.abort();
    pending.clear();
  }
  function turn(input: RunInput, account?: string) {
    const id = input.thread!;
    const prior = pending.get(id);
    prior?.stop.abort();
    pending.delete(id);
    const identity = JSON.stringify([
      input.cwd,
      account,
      input.model,
      input.access,
      input.folders,
      input.skills,
    ]);
    const use =
      input.backgroundCompactionEnabled &&
      prior?.ready &&
      prior.source === input.sessionId &&
      prior.identity === identity &&
      !input.forkSession &&
      !input.resumeSessionAt &&
      !input.prompt.startsWith("/");
    if (use) input.sessionId = prior!.ready;
    let session: string | undefined;
    let cursor: string | undefined;
    let nearLimit = false;
    return {
      applied: !!use,
      observe(event: AgentEvent) {
        if (event.type === "session") session = event.value;
        if (event.type === "cursor") cursor = event.value;
        if (event.type === "context" && event.value.window)
          nearLimit = event.value.used >= Math.max(event.value.window * 0.7, event.value.window - 45000);
      },
      prepare(launch: Launch) {
        if (
          !nearLimit ||
          !session ||
          !cursor ||
          !input.backgroundCompactionEnabled ||
          input.access === "read-only" ||
          !id ||
          launch.env?.DISABLE_COMPACT ||
          launch.env?.DISABLE_AUTO_COMPACT
        )
          return;
        const stop = new AbortController();
        const item: Preparation = { source: session, identity, stop };
        pending.set(id, item);
        let fork: string | undefined;
        let compacted = false;
        const job = run(
          {
            provider: "claude",
            cwd: input.cwd,
            access: "approval-required",
            model: input.model,
            sessionId: session,
            resumeSessionAt: cursor,
            forkSession: true,
            prompt: "/compact",
            skills: input.skills,
            signal: AbortSignal.any([stop.signal, AbortSignal.timeout(20 * 60000)]),
          },
          (event) => {
            if (event.type === "session") fork = event.value;
            if (
              event.type === "tool" &&
              event.value.name === "Compact context" &&
              event.value.status === "completed"
            )
              compacted = true;
          },
          launch,
        )
          .then(() => {
            if (compacted && fork && fork !== item.source && !stop.signal.aborted) item.ready = fork;
          })
          .catch(() => {})
          .finally(() => {
            if (!item.ready && pending.get(id) === item) pending.delete(id);
            work.delete(job);
          });
        work.add(job);
      },
    };
  }
  return {
    turn,
    clear,
    async close() {
      clear();
      await Promise.all(work);
    },
  };
}
