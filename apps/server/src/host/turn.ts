import { Effect, Schema } from "effect";

/** Give the provider time to persist its last messages after a user Stop. */
const STOP_WITHIN = 5000;

export class TurnFailure extends Schema.TaggedError<TurnFailure>()("TurnFailure", {
  cause: Schema.Defect(),
}) {}

export const attempt = <A>(work: () => PromiseLike<A>) =>
  Effect.tryPromise({ try: work, catch: (cause) => new TurnFailure({ cause }) });

const stopped = (signal: AbortSignal) =>
  Effect.callback<void>((resume) => {
    const stop = () => resume(Effect.void);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", stop));
  });

type Pending = { delegated: boolean; start: () => void };

/** T3's turn workers can take another launch after ten seconds. Keep a hard
 * bound on outstanding work and leave room for a parent and its delegate. */
export function turnSlots(configured = Number(process.env.WCB_PARALLEL_TURNS)) {
  const override = Number.isSafeInteger(configured) && configured > 0;
  const hard = override ? configured + 1 : 64;
  const pending = new Set<Pending>();
  let launching = 0;
  let regular = 0;
  let delegates = 0;
  function drain() {
    for (const entry of pending) {
      if (launching >= 20 || regular + delegates >= hard) return;
      if ((entry.delegated ? delegates : regular) >= hard - 1) continue;
      pending.delete(entry);
      entry.start();
    }
  }

  return function run<E>(
    work: Effect.Effect<void, E>,
    signal: AbortSignal,
    delegated: boolean,
    status: (value: string) => void,
    launched: Effect.Effect<void> = Effect.never,
  ) {
    return Effect.gen(function* () {
      let started = false;
      let queued = false;
      let launchingNow = false;
      const releaseLaunch = () => {
        if (!launchingNow) return;
        launchingNow = false;
        launching--;
        drain();
      };
      const acquire = Effect.callback<void>((resume) => {
        const entry = {
          delegated,
          start() {
            if (signal.aborted) return resume(Effect.void);
            started = launchingNow = true;
            launching++;
            if (delegated) delegates++;
            else regular++;
            resume(Effect.void);
          },
        };
        pending.add(entry);
        drain();
        queued = pending.has(entry);
        if (queued) status("queued");
        return Effect.sync(() => pending.delete(entry));
      });
      const admitted = Effect.gen(function* () {
        yield* acquire;
        if (signal.aborted) return;
        if (queued) status("starting");
        yield* launched.pipe(
          Effect.timeoutOption(10000),
          Effect.andThen(Effect.sync(releaseLaunch)),
          Effect.forkChild,
        );
        yield* work;
      });
      const deadline = stopped(signal).pipe(
        Effect.andThen(() => (started ? Effect.sleep(STOP_WITHIN) : Effect.void)),
        Effect.andThen(Effect.fail(new TurnFailure({ cause: Error("Aborted") }))),
      );
      yield* Effect.raceFirst(admitted, deadline).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (!started) return;
            if (delegated) delegates--;
            else regular--;
            if (launchingNow) releaseLaunch();
            else drain();
          }),
        ),
      );
    });
  };
}
