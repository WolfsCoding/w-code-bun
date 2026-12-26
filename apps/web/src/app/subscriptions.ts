import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";

/** Changes arriving during a read need only one further read. Never apply responses out of order. */
export function onChanges<R>(
  listen: (changed: () => void) => () => void,
  refresh: Effect.Effect<void, never, R>,
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const changes = yield* Queue.dropping<void>(1);
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          listen(() => {
            Queue.offerUnsafe(changes, undefined);
          }),
        ),
        (stop) => Effect.sync(stop),
      );
      while (true) {
        yield* Queue.take(changes);
        yield* refresh;
      }
    }),
  );
}

/** Long polls always resume at the last delivered version, even after a failed request. */
export function followVersions<A extends { version: number }, E, R>(
  ask: (seen: number) => Effect.Effect<A, E, R>,
  on: (events: A) => void,
  unavailable: (error: E) => boolean = () => false,
  pause = Effect.sleep(2000),
  live = () => true,
) {
  return Effect.gen(function* () {
    let seen = 0;
    while (live()) {
      const result = yield* Effect.result(ask(seen));
      if (Result.isFailure(result)) {
        if (unavailable(result.failure)) return;
        yield* pause;
      } else {
        if (!live()) return;
        seen = result.success.version;
        on(result.success);
      }
    }
  });
}
