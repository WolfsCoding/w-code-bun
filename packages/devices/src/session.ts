import { Data, Effect, Exit, Fiber, RcRef, Scope } from "effect";
import type { TouchPhase } from ".";
import type { Viewer } from "./run";

type Point = { x: number; y: number };
/** A finger that goes down, moves in a straight line and goes up after `ms`. */
export async function drag(
  touch: (phase: TouchPhase, x: number, y: number) => unknown,
  from: Point,
  to: Point,
  ms: number,
) {
  await touch("down", from.x, from.y);
  const steps = Math.max(1, Math.round(ms / 16));
  for (let step = 1; step <= steps; step++) {
    await Bun.sleep(ms / steps);
    const at = (a: number, b: number) => a + ((b - a) * step) / steps;
    await touch("move", at(from.x, to.x), at(from.y, to.y));
  }
  await touch("up", to.x, to.y);
}

/** A connection to a running device that films it and takes input. */
type Session = {
  ended: Promise<void>;
  close: () => void;
  /** Sends the video until the returned function is called. */
  watch: (viewer: Viewer) => () => void;
};
export class DeviceStreamError extends Data.TaggedError("DeviceStreamError")<{
  message: string;
  cause?: unknown;
}> {}

export const streamError = (cause: unknown) =>
  cause instanceof DeviceStreamError
    ? cause
    : new DeviceStreamError({ message: cause instanceof Error ? cause.message : String(cause), cause });

export const deviceIO = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: streamError });

/** Both the caller and the device owner can interrupt the work and wait for its cleanup. */
export const inDeviceScope =
  (owner: Scope.Scope) =>
  <A, E>(work: Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkIn(work, owner, { startImmediately: true });
      return yield* Fiber.join(fiber).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber)));
    });

/** One session for everyone who uses a device at the same time. It ends with the last of them. */
export function shareSession<T extends Session>(open: () => Promise<T>) {
  const owner = Scope.makeUnsafe();
  let closing: Promise<void> | undefined;
  // Android can borrow a live connection for input, but should use adb when none is open.
  let current: Promise<T> | undefined;
  const acquire = Effect.gen(function* () {
    const opening = (current = yield* Effect.try({ try: open, catch: streamError }));
    const forget = () => {
      if (current === opening) current = undefined;
    };
    const session = yield* Effect.acquireRelease(
      deviceIO(() => opening).pipe(Effect.onError(() => Effect.sync(forget))),
      (session) =>
        Effect.sync(() => {
          forget();
          session.close();
        }),
    );
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        yield* Effect.promise(() => session.ended);
        if (current !== opening) return;
        forget();
        yield* RcRef.invalidate(shared);
      }),
    );
    return session;
  });
  const shared: RcRef.RcRef<T, DeviceStreamError> = Effect.runSync(
    RcRef.make({ acquire }).pipe(Scope.provide(owner)),
  );
  const subscribe = Effect.fn("DeviceSession.watch")(function* (viewer: Viewer) {
    const session = yield* RcRef.get(shared);
    yield* Effect.acquireRelease(
      Effect.try({ try: () => session.watch(viewer), catch: streamError }),
      (leave) => Effect.sync(leave),
    );
  });
  return {
    watch(viewer: Viewer) {
      const scope = Scope.makeUnsafe();
      return Effect.runPromise(
        subscribe(viewer).pipe(
          Scope.provide(scope),
          Effect.onError(() => Scope.close(scope, Exit.void)),
          Effect.as(() => {
            Effect.runFork(Scope.close(scope, Exit.void));
          }),
        ),
      );
    },
    during<R>(work: (session: T) => R | Promise<R>) {
      return Effect.runPromise(
        RcRef.get(shared).pipe(
          Effect.flatMap((session) => deviceIO(async () => work(session))),
          Effect.scoped,
        ),
      );
    },
    current: async () => current?.catch(() => undefined),
    close: () => (closing ??= Effect.runPromise(Scope.close(owner, Exit.void))),
  };
}
