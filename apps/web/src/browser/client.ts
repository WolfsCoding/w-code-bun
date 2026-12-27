import * as Effect from "effect/Effect";
import { useSyncExternalStore } from "react";
import { connectBrowser } from "../app/api";
import type { BrowserEvent, BrowserProfile, BrowserRequest, ThreadBrowser } from "@w-code/browser/types";

/** `device`: this page belongs to a paired device, so the pages run on another computer. */
type State = {
  ready: boolean;
  device: boolean;
  available: boolean;
  threads: Record<string, ThreadBrowser>;
  profiles: BrowserProfile[];
};
export type BrowserClient = ReturnType<typeof browserClient>;

/** The window's one line to the pages of all threads. It connects with the first subscriber. */
function browserClient() {
  let state: State = { ready: false, device: false, available: true, threads: {}, profiles: [] };
  let socket: WebSocket | undefined;
  const watchers = new Set<() => void>();
  const listeners = new Set<(event: BrowserEvent) => void>();
  let onFrame: ((image: ArrayBuffer) => void) | undefined;
  function set(next: State) {
    state = next;
    watchers.forEach((watch) => watch());
  }
  function send(message: BrowserRequest | Blob) {
    if (state.ready) socket!.send(message instanceof Blob ? message : JSON.stringify(message));
  }
  function receive({ data }: MessageEvent<string | ArrayBuffer>) {
    if (typeof data !== "string") return onFrame ? onFrame(data) : send({ type: "ack" });
    const event = JSON.parse(data) as BrowserEvent;
    if (event.type === "ready") {
      const { device, available, threads, profiles } = event;
      set({ ready: true, device, available, threads, profiles });
    }
    if (event.type === "profiles") set({ ...state, profiles: event.profiles });
    if (event.type === "thread")
      set({ ...state, threads: { ...state.threads, [event.thread]: event.state } });
    listeners.forEach((listen) => listen(event));
  }
  let disconnect: (() => void) | undefined;
  const connect = Effect.gen(function* () {
    while (true) {
      const code = yield* Effect.acquireUseRelease(
        Effect.sync(connectBrowser),
        (ws) =>
          Effect.callback<number>((resume) => {
            socket = ws;
            ws.onmessage = receive;
            ws.onclose = ({ code }) => resume(Effect.succeed(code));
          }),
        (ws) =>
          Effect.sync(() => {
            ws.onopen = ws.onmessage = ws.onclose = null;
            ws.close();
            socket = undefined;
            set({ ...state, ready: false });
          }),
      );
      // The host stopped or refused this window.
      if (code === 1001 || code === 1008) return;
      yield* Effect.sleep(1000);
    }
  });
  return {
    send,
    subscribe(watch: () => void) {
      watchers.add(watch);
      disconnect ??= Effect.runCallback(connect);
      return () => {
        watchers.delete(watch);
        if (!watchers.size) {
          disconnect?.();
          disconnect = undefined;
        }
      };
    },
    read: () => state,
    listen(listener: (event: BrowserEvent) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** One surface at a time draws the page. */
    draw(frame: (image: ArrayBuffer) => void) {
      onFrame = frame;
      return () => {
        if (onFrame === frame) onFrame = undefined;
      };
    },
  };
}
export const browser = browserClient();
const none = () => () => {};
export const useBrowserState = (enabled: boolean) =>
  useSyncExternalStore(enabled ? browser.subscribe : none, browser.read);

/** Match the host's reply even if another window changes the list at the same time. */
export function changeProfile(message: Extract<BrowserRequest, { requestId?: string }>) {
  const requestId = crypto.randomUUID();
  return new Promise<string | undefined>((resolve, reject) => {
    if (!browser.read().ready) return reject(Error("Browser disconnected."));
    const timer = setTimeout(() => finish(undefined, "No response from the browser."), 15000);
    const stop = browser.listen((event) => {
      if (event.type === "profileResult" && event.requestId === requestId)
        finish(event.profile, event.error);
    });
    function finish(id?: string, error?: string) {
      clearTimeout(timer);
      stop();
      if (error) reject(Error(error));
      else resolve(id);
    }
    browser.send({ ...message, requestId });
  });
}

export function newProfileName(base: string) {
  const taken = new Set(browser.read().profiles.map((profile) => profile.name));
  let name = base;
  for (let n = 2; taken.has(name); n++) name = base + " " + n;
  return name;
}
