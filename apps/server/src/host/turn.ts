import { Effect, Schema } from "effect";

/** Give the provider time to persist its last messages after a user Stop. */
const STOP_WITHIN = 5000;

export class TurnFailure extends Schema.TaggedError<TurnFailure>()("TurnFailure", {
  cause: Schema.Defect(),
}) {}

export const attempt = <A>(work: () => PromiseLike<A>) =>
  Effect.tryPromise({ try: work, catch: (cause) => new TurnFailure({ cause }) });

export const stopDeadline = (signal: AbortSignal) =>
  Effect.callback<void>((resume) => {
    const stop = () => resume(Effect.void);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", stop));
  }).pipe(
    Effect.andThen(Effect.sleep(STOP_WITHIN)),
    Effect.andThen(Effect.fail(new TurnFailure({ cause: Error("Aborted") }))),
  );
