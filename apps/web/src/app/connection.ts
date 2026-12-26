import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { useEffect, useState, useSyncExternalStore } from "react";

/** The host does not answer right now. The page keeps trying to reach it. */
export class Disconnected extends Error {
  readonly _tag = "Disconnected";
  constructor() {
    super("Lost the connection to W Code. Try again once it is back.");
  }
}

/** Set while the host does not answer. `tries` counts the attempts that failed since. */
export type Outage = { since: number; tries: number };
let outage: Outage | undefined;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
function setOutage(next: Outage | undefined) {
  outage = next;
  for (const listener of [...listeners]) listener();
}

const FIRST_WAIT = 1000;
const LONGEST_WAIT = 15_000;
let retry: (() => void) | undefined;
let lose: (() => void) | undefined;
/** Tries to reach the host now instead of after the current wait. */
export const retryNow = () => retry?.();
/** Tells that a request got no answer. The socket is then checked with a new one. */
export const noAnswer = () => lose?.();

/** One live socket per attempt. A retry or a lost heartbeat closes its entire scope. */
export function keepConnected(
  open: () => WebSocket,
  closed: (code: number) => boolean,
  watch?: (socket: WebSocket) => Effect.Effect<void>,
  events: EventTarget = window,
) {
  const monitor = Effect.gen(function* () {
    let wait = FIRST_WAIT;
    while (true) {
      const wake = yield* Deferred.make<"lost" | "retry" | "stop">();
      const finish = (reason: "lost" | "retry" | "stop") => {
        Deferred.doneUnsafe(wake, Effect.succeed(reason));
      };
      lose = () => {
        if (!outage) finish("lost");
      };
      retry = () => {
        if (outage) finish("retry");
      };
      const result = yield* Effect.scoped(
        Effect.gen(function* () {
          const socket = yield* Effect.try(open).pipe(Effect.orElseSucceed(() => undefined));
          if (!socket) return "lost" as const;
          const opened = () => {
            wait = FIRST_WAIT;
            setOutage(undefined);
          };
          const ended = ({ code }: CloseEvent) => finish(closed(code) ? "stop" : "lost");
          socket.addEventListener("open", opened);
          socket.addEventListener("close", ended);
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              socket.removeEventListener("open", opened);
              socket.removeEventListener("close", ended);
              socket.onopen = socket.onmessage = null;
              socket.close();
            }),
          );
          if (watch) yield* Effect.forkScoped(watch(socket));
          return yield* Deferred.await(wake);
        }),
      );
      if (result === "stop") return;
      if (result === "retry") continue;
      const now = yield* Deferred.make<void>();
      retry = () => {
        Deferred.doneUnsafe(now, Effect.void);
      };
      setOutage(outage ? { ...outage, tries: outage.tries + 1 } : { since: Date.now(), tries: 0 });
      yield* Deferred.await(now).pipe(Effect.timeoutOption(wait));
      wait = Math.min(wait * 2, LONGEST_WAIT);
    }
  });
  // Without a network this computer's own host still answers, and only that one.
  const network = () => {
    if (!["127.0.0.1", "localhost"].includes(location.hostname)) noAnswer();
  };
  events.addEventListener("offline", network);
  events.addEventListener("online", retryNow);
  const stop = Effect.runCallback(monitor);
  return () => {
    stop();
    events.removeEventListener("offline", network);
    events.removeEventListener("online", retryNow);
    retry = lose = undefined;
  };
}

/** Waiting fibers unsubscribe on both reconnection and interruption. */
export const whenConnected = Effect.callback<void>((resume) => {
  if (!outage) return resume(Effect.void);
  const stop = subscribe(() => {
    if (outage) return;
    stop();
    resume(Effect.void);
  });
  return Effect.sync(stop);
});
export const connected = () => Effect.runPromise(whenConnected);
/** Aborts when the connection is lost. A stream can hang on a dead connection for minutes. */
export function untilLost() {
  const lost = new AbortController();
  const stop = subscribe(() => outage && lost.abort());
  return { signal: lost.signal, stop };
}

/** The outage once it has lasted longer than a short drop. */
export function useOutage(grace = 2000) {
  const now = useSyncExternalStore(subscribe, () => outage);
  const [shown, show] = useState(false);
  const since = now?.since;
  useEffect(() => {
    show(false);
    if (since === undefined) return;
    return Effect.runCallback(
      Effect.sleep(Math.max(0, since + grace - Date.now())).pipe(Effect.map(() => show(true))),
    );
  }, [since, grace]);
  return shown ? now : undefined;
}
