import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** A host callback failed. Keep its original error for the existing RPC and MCP boundaries. */
export class ThreadOperationError extends Schema.TaggedError<ThreadOperationError>()(
  "ThreadOperationError",
  { operation: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return `Could not ${this.operation}.`;
  }
}

export class ThreadRefusal extends Schema.TaggedError<ThreadRefusal>()("ThreadRefusal", {
  message: Schema.String,
}) {}

export type ThreadFailure = ThreadOperationError | ThreadRefusal;
export const refuse = (message: string) => Effect.fail(new ThreadRefusal({ message }));
export const attempt = <A>(operation: string, work: () => A) =>
  Effect.try({ try: work, catch: (cause) => new ThreadOperationError({ operation, cause }) });
export const io = <A>(operation: string, work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (cause) => new ThreadOperationError({ operation, cause }) });

/** A disconnect stops the subscriber. It never issues a cancellation to the running turn. */
export const disconnected = (signal: AbortSignal) =>
  Effect.callback<void>((resume) => {
    const stop = () => resume(Effect.void);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", stop));
  });

export const originalError = (failure: ThreadFailure) =>
  failure._tag === "ThreadOperationError" ? failure.cause : failure;

/** Injected hosts may still supply a plain Promise callback. */
export type TurnCallback<Args extends unknown[], A> = ((...args: Args) => Promise<A>) & {
  effect?: (...args: Args) => Effect.Effect<A, ThreadFailure>;
};

export function turnOperation<Args extends unknown[], A>(
  operation: string,
  callback: TurnCallback<Args, A>,
) {
  return callback.effect ?? ((...args: Args) => io(operation, () => callback(...args)));
}

/** Promise entry point for the host, with the original operation available to Effect callers. */
export function threadMethod<Args extends unknown[], A>(
  effect: (...args: Args) => Effect.Effect<A, ThreadFailure>,
) {
  return Object.assign(
    (...args: Args) => Effect.runPromise(Effect.mapError(effect(...args), originalError)),
    { effect },
  );
}
