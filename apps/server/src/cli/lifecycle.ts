import { Context, Data, Deferred, Effect, Layer } from "effect";

export class CliError extends Data.TaggedError("CliError")<{ message: string }> {
  static from(cause: unknown) {
    return new CliError({ message: cause instanceof Error ? cause.message : String(cause) });
  }
}

export const attempt = <A>(run: () => A) => Effect.try({ try: run, catch: CliError.from });
export const waitFor = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: CliError.from });

export class Shutdown extends Context.Service<
  Shutdown,
  {
    readonly stop: () => void;
    readonly await: Effect.Effect<void>;
  }
>()("@w-code/cli/Shutdown") {
  static layer(
    signals: {
      once(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
      off(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
    } = process,
  ) {
    return Layer.effect(
      Shutdown,
      Effect.gen(function* () {
        const done = yield* Deferred.make<void>();
        const stop = () => {
          Deferred.doneUnsafe(done, Effect.void);
        };
        for (const event of ["SIGINT", "SIGTERM"] as const) {
          yield* Effect.acquireRelease(
            Effect.sync(() => signals.once(event, stop)),
            () => Effect.sync(() => signals.off(event, stop)),
          );
        }
        return { stop, await: Deferred.await(done) };
      }),
    );
  }
}
