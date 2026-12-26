import { AsyncLocalStorage } from "node:async_hooks";
import { Effect } from "effect";

// The public provider interfaces are Promise-based. Carry the caller's lifetime through
// their async helpers without binding a shared client to any one task.
type Operation = { signal: AbortSignal; pending: Set<Promise<unknown>> };
const current = new AsyncLocalStorage<Operation>();

export function providerCall<A, E>(
  work: (signal: AbortSignal) => Promise<A>,
  failure: (cause: unknown) => E,
) {
  return Effect.suspend(() => {
    const pending = new Set<Promise<unknown>>();
    return Effect.tryPromise({
      try: (signal) => current.run({ signal, pending }, work, signal),
      catch: failure,
    }).pipe(
      // Aborting a command starts its finalizers. Wait for them to reap the child.
      Effect.onInterrupt(() => Effect.promise(() => Promise.allSettled(pending))),
    );
  });
}

export function runProvider<A, E>(effect: Effect.Effect<A, E>, signal?: AbortSignal): Promise<A> {
  return runOperation((signal) => Effect.runPromise(effect, { signal }), signal);
}

export function runOperation<A>(
  start: (signal?: AbortSignal) => Promise<A>,
  signal?: AbortSignal,
): Promise<A> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const parent = current.getStore();
  if (!parent) return start(signal);
  const lifetime = signal ? AbortSignal.any([parent.signal, signal]) : parent.signal;
  if (lifetime.aborted) return Promise.reject(lifetime.reason);
  const running = start(lifetime);
  parent.pending.add(running);
  const done = () => parent.pending.delete(running);
  void running.then(done, done);
  return running;
}
