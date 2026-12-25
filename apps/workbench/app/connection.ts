import { useEffect, useState, useSyncExternalStore } from "react";

/** The host does not answer right now. The page keeps trying to reach it. */
export class Disconnected extends Error {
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

/** Keeps the one socket that says whether the host answers. `open` makes a new one each time. */
export function keepConnected(open: () => WebSocket, closed: (code: number) => boolean) {
  let socket: WebSocket;
  let timer: number | undefined;
  let wait = FIRST_WAIT;
  function connect() {
    clearTimeout(timer);
    socket = open();
    socket.addEventListener("open", opened);
    socket.addEventListener("close", ended);
  }
  function leave() {
    clearTimeout(timer);
    socket.removeEventListener("open", opened);
    socket.removeEventListener("close", ended);
    socket.close();
  }
  function opened() {
    wait = FIRST_WAIT;
    setOutage(undefined);
  }
  function ended({ code }: CloseEvent) {
    if (!closed(code)) failed();
  }
  function failed() {
    leave();
    setOutage(outage ? { ...outage, tries: outage.tries + 1 } : { since: Date.now(), tries: 0 });
    timer = window.setTimeout(connect, wait);
    wait = Math.min(wait * 2, LONGEST_WAIT);
  }
  lose = () => {
    if (!outage) failed();
  };
  retry = () => {
    if (!outage) return;
    leave();
    connect();
  };
  // Without a network this computer's own host still answers, and only that one.
  const network = () => {
    if (!["127.0.0.1", "localhost"].includes(location.hostname)) noAnswer();
  };
  window.addEventListener("offline", network);
  window.addEventListener("online", retryNow);
  connect();
  return () => {
    leave();
    window.removeEventListener("offline", network);
    window.removeEventListener("online", retryNow);
    retry = lose = undefined;
  };
}

/** Resolves once the host answers. */
export function connected() {
  return new Promise<void>((resolve) => {
    if (!outage) return resolve();
    const stop = subscribe(() => {
      if (outage) return;
      stop();
      resolve();
    });
  });
}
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
    const timer = setTimeout(() => show(true), since + grace - Date.now());
    return () => clearTimeout(timer);
  }, [since, grace]);
  return shown ? now : undefined;
}
