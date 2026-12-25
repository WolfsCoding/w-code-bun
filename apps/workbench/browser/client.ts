import { useSyncExternalStore } from "react";
import { connectBrowser } from "../app/api";
import type {
  BrowserEvent,
  BrowserProfile,
  BrowserRequest,
  ThreadBrowser,
} from "../../../packages/browser/types";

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
  function connect() {
    socket = connectBrowser();
    socket.onmessage = ({ data }) => {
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
    };
    socket.onclose = ({ code }) => {
      set({ ...state, ready: false });
      // 1001 and 1008 are the host's own words: it stopped, or this window may not connect.
      if (code !== 1001 && code !== 1008) setTimeout(connect, 1000);
    };
  }
  return {
    send,
    subscribe(watch: () => void) {
      if (!socket) connect();
      watchers.add(watch);
      return () => void watchers.delete(watch);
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
