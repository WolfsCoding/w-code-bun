import { Cause, Data, Effect, Exit, Fiber, Scope } from "effect";

export class TaskError extends Data.TaggedError("TaskError")<{
  operation: string;
  message: string;
}> {}

export const taskError = (operation: string, cause: unknown) =>
  new TaskError({ operation, message: cause instanceof Error ? cause.message : String(cause) });

export const taskIO = <A>(operation: string, run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => taskError(operation, cause) });

/** Register work synchronously so a second pump in the same tick sees the first pump’s claims. */
export function taskScope() {
  const scope = Scope.makeUnsafe("parallel");
  let closing: Promise<void> | undefined;
  return {
    run<A, E>(work: Effect.Effect<A, E>, signal?: AbortSignal) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkIn(work, scope, { startImmediately: true });
          return yield* Fiber.join(fiber).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber)));
        }),
        { signal },
      );
    },
    fork<A, E>(work: Effect.Effect<A, E>) {
      return Effect.runSync(
        Effect.forkIn(
          work.pipe(
            Effect.tapCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Effect.sync(() => console.error("Task failed.", Cause.pretty(cause))),
            ),
          ),
          scope,
          { startImmediately: true },
        ),
      );
    },
    close: () => (closing ??= Effect.runPromise(Scope.close(scope, Exit.void))),
  };
}

export type TaskScope = ReturnType<typeof taskScope>;
