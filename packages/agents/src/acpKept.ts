/** An agent that waits for the next message of its thread. */
type Kept<Agent> = {
  /** The session it has open. */
  session: string;
  /** How and where it was started. A turn that needs it otherwise cannot go on in it. */
  key: string;
  agent: Agent;
  /** Settles when the process is gone. */
  closed: Promise<unknown>;
  close: () => Promise<void>;
  /** Ends the process at once, for an app that is closing. */
  stop: () => void;
};

const IDLE = 4 * 60 * 60 * 1000;

/** The agents that cannot open a session again, by thread. Their conversation ends with them. */
export function keptAgents<Agent>(idle = IDLE) {
  const all = new Map<string, Kept<Agent> & { timer: Timer }>();
  function release(thread: string) {
    const kept = all.get(thread);
    clearTimeout(kept?.timer);
    all.delete(thread);
    return kept;
  }
  return {
    keep(thread: string, kept: Kept<Agent>) {
      void release(thread)?.close();
      const timer = setTimeout(() => void release(thread)?.close(), idle);
      timer.unref();
      const entry = { ...kept, timer };
      all.set(thread, entry);
      const gone = () => all.get(thread) === entry && void release(thread)?.close();
      kept.closed.then(gone, gone);
    },
    /** Hands over the agent of the thread when it can go on with `session`, and else ends it. */
    take(thread: string, key: string, session?: string) {
      const kept = release(thread);
      if (kept && kept.session === session && kept.key === key) return kept.agent;
      void kept?.close();
    },
    close: (thread: string) => void release(thread)?.close(),
    stop() {
      for (const thread of [...all.keys()]) release(thread)?.stop();
    },
  };
}
