import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { ProfileInUse } from "@w-code/server/host/profile";
import { HostControl } from "@w-code/remote/control";
import { DesktopError, native } from "./nativeEffect";

/** A just-closed app can hold the lock briefly without answering its control socket. */
export const takeProfile = Effect.fn("desktop.takeProfile")(function* <
  A extends { close(): Promise<unknown> },
>(open: () => A, retries: number = 50) {
  const control = yield* HostControl;
  const acquire = Effect.acquireRelease(
    Effect.try({
      try: open,
      catch: (cause) => (cause instanceof ProfileInUse ? cause : DesktopError.from(cause)),
    }),
    (account) => Effect.promise(() => account.close()),
  );
  for (let remaining = retries; ; remaining--) {
    const result = yield* Effect.result(acquire);
    if (result._tag === "Success") return { kind: "local", account: result.success } as const;
    const error = result.failure;
    if (!(error instanceof ProfileInUse)) return yield* Effect.fail(error);
    const host = yield* control("window").pipe(Effect.catch(() => Effect.succeed(undefined)));
    if (host?.kind === "app") {
      if (yield* control("show").pipe(Effect.catch(() => Effect.succeed(false))))
        return { kind: "shown" } as const;
      return yield* Effect.fail(error);
    }
    if (host) return { kind: "remote", url: host.url } as const;
    if (!remaining) return yield* Effect.fail(error);
    yield* Effect.sleep(100);
  }
});

type Host = { running: number; close(): Promise<unknown> };

/** A host owns its windows across frontend replacements. Closing its last view releases the
 * native resources immediately, then waits for the host to finish draining its connections. */
const makeDesktopHosts = Effect.gen(function* () {
  const owner = yield* Effect.scope;
  const hosts = new Set<Host>();
  // Closing a child scope detaches it from the owner immediately. The account must
  // outlive even those hosts whose windows have already started closing.
  const closing = new Set<Promise<unknown>>();
  const awaitDrained = Effect.suspend(() =>
    closing.size ? Effect.asVoid(Effect.promise(() => Promise.allSettled(closing))) : Effect.void,
  );
  yield* Effect.addFinalizer(() => awaitDrained);
  const running = () => [...hosts].reduce((count, host) => count + host.running, 0);
  const open = Effect.fn("desktop.openHost")(function* <A extends Host>(
    start: () => A,
    beforeClose: () => void,
    afterClose: () => void,
  ) {
    const scope = yield* Scope.fork(owner);
    const host = yield* Effect.acquireRelease(native(start), (host) =>
      Effect.gen(function* () {
        hosts.delete(host);
        // Start shutting down the local host before closing machines routed through it.
        const closeMachines = Effect.sync(afterClose);
        const draining = yield* Effect.sync(() => host.close()).pipe(
          Effect.onError(() => closeMachines),
        );
        closing.add(draining);
        yield* closeMachines.pipe(
          Effect.ensuring(Effect.promise(() => draining)),
          Effect.ensuring(Effect.sync(() => closing.delete(draining))),
        );
      }),
    ).pipe(
      Scope.provide(scope),
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
    );
    hosts.add(host);
    yield* Scope.addFinalizer(scope, Effect.sync(beforeClose));
    const close = Scope.close(scope, Exit.void);
    return { host, close, closeLast: close.pipe(Effect.ensuring(awaitDrained)) };
  });
  return { running, open };
});

export class DesktopHosts extends Context.Service<
  DesktopHosts,
  Effect.Success<typeof makeDesktopHosts>
>()("@w-code/desktop/Hosts") {
  static readonly layer = Layer.effect(DesktopHosts, makeDesktopHosts);
}
