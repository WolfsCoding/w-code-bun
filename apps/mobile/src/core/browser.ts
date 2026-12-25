import type {
  BrowserEvent,
  BrowserRequest,
  LocalServer,
  SelectMenu,
  Size,
  ThreadBrowser,
} from "../../../../packages/browser/types";
import type { Session } from "./session";
import { changeOf } from "./shell";

/*
 * The computer's built-in browser on the phone. The pages run on the computer, which sends pictures
 * of the one that is shown and takes taps and keys. It is all of one thread.
 */
/** A picture of the page. The next one comes after `drawn`, so a slow phone is not flooded. */
export type Frame = { id: number; uri: string };
type Shown = Pick<ThreadBrowser, "tabs" | "active" | "agent" | "ask" | "stopped">;
export type BrowserView = {
  isOpen: boolean;
  closed?: { text: string; isLost: boolean };
  /** False when the computer has no browser W Code can use. */
  isAvailable: boolean;
  state: Shown;
  /** The size of the page that is shown, which can be larger than the screen. */
  page?: Size;
  frames: Frame[];
  menu?: SelectMenu;
  servers?: LocalServer[];
  problem: string;
};
const keys = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
};
export type PageKey = keyof typeof keys;

const none: Shown = { tabs: [], active: null, stopped: false };
const isJpeg = (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xd8;
function pictureOf(bytes: Uint8Array) {
  let text = "";
  for (let at = 0; at < bytes.length; at += 8192)
    text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return `data:image/${isJpeg(bytes) ? "jpeg" : "png"};base64,${btoa(text)}`;
}

/** `scale` is how many pixels the phone draws for one of a page. */
export function browserOf(session: Pick<Session, "socket">, thread: string, scale: number) {
  let view: BrowserView = {
    isOpen: false,
    isAvailable: true,
    state: none,
    frames: [],
    problem: "",
  };
  let socket: ReturnType<Session["socket"]> | undefined;
  let room: Size | undefined;
  /** What the computer was last asked to show. */
  let asked = "";
  /** Counts pictures: how many came, and how many of them are done with. */
  let count = 0;
  let drawn = 0;
  const watchers = new Set<() => void>();
  function show(change: Partial<BrowserView>) {
    view = { ...view, ...change };
    for (const watcher of [...watchers]) watcher();
  }
  const send = (request: BrowserRequest) => {
    if (view.isOpen) socket?.send(JSON.stringify(request));
  };
  const tabOf = ({ tabs, active }: Shown) => tabs.find(({ id }) => id === active);
  /** Runs `work` on the tab that is shown. */
  const onTab = (work: (tab: string) => BrowserRequest) => {
    const tab = tabOf(view.state);
    if (tab) send(work(tab.id));
  };
  function look() {
    if (!view.isOpen || !room) return;
    const tab = tabOf(view.state)?.id ?? null;
    const next = JSON.stringify([tab, room]);
    if (next === asked) return;
    const before = asked && JSON.parse(asked)[0];
    asked = next;
    if (before !== tab) {
      // The computer stops waiting for answers about the page it no longer shows.
      drawn = count;
      show({ frames: [], page: undefined, menu: undefined });
    }
    send({ type: "view", tab, ...room });
  }
  function hear(event: BrowserEvent) {
    switch (event.type) {
      case "ready":
        show({
          isOpen: true,
          isAvailable: event.available,
          state: event.threads[thread] ?? none,
        });
        send({ type: "servers" });
        return look();
      case "thread":
        if (event.thread !== thread) return;
        show({ state: event.state });
        return look();
      case "viewing":
        if (event.tab === view.state.active)
          show({ page: { width: event.width, height: event.height } });
        return;
      case "options":
        if (event.tab === view.state.active) show({ menu: event.menu ?? undefined });
        return;
      case "servers":
        return show({ servers: event.servers });
      case "error":
        return show({ problem: event.message });
    }
  }
  function connect() {
    socket?.close();
    asked = "";
    drawn = count;
    show({ isOpen: false, closed: undefined, frames: [], menu: undefined, problem: "" });
    const mine = session.socket("/api/browser", {
      // The gateway signed this phone in, so the browser needs no token.
      open: () => mine.send(JSON.stringify({ type: "open", token: "", scale })),
      message(data) {
        if (typeof data === "string") return hear(JSON.parse(data));
        show({ frames: [...view.frames, { id: ++count, uri: pictureOf(data) }] });
      },
      close(code, reason) {
        socket = undefined;
        show({
          isOpen: false,
          closed: { text: reason || "The connection to the browser was lost.", isLost: code === 1006 },
        });
      },
    });
    socket = mine;
  }
  const input = (event: Extract<BrowserRequest, { type: "input" }>["input"]) =>
    onTab((tab) => ({ type: "input", tab, input: event }));
  function press(key: PageKey) {
    for (const action of ["down", "up"] as const)
      input({ type: "key", action, key, code: key, keyCode: keys[key], modifiers: 0, repeat: false });
  }
  return {
    get: () => view,
    watch(watcher: () => void) {
      watchers.add(watcher);
      return () => void watchers.delete(watcher);
    },
    connect,
    /** The pages stay open on the computer. */
    leave() {
      socket?.close();
      socket = undefined;
    },
    resize(size: Size) {
      room = { width: Math.round(size.width), height: Math.round(size.height) };
      look();
    },
    /** The picture is on screen, so older ones can go and the computer may send another. */
    drawn(id: number) {
      if (id <= drawn) return;
      const news = id - drawn;
      drawn = id;
      show({ frames: view.frames.filter((frame) => frame.id >= id) });
      // The computer waits for an answer to each, also to one that was never seen.
      for (let i = 0; i < news; i++) send({ type: "ack" });
    },
    /** What was typed can be an address, a port of the computer or words to search for. */
    open(url: string) {
      show({ problem: "" });
      const tab = tabOf(view.state);
      send(tab ? { type: "go", tab: tab.id, url } : { type: "new", thread, url });
    },
    openTab: () => send({ type: "new", thread }),
    findServers: () => send({ type: "servers" }),
    select: (tab: string) => send({ type: "select", tab }),
    close: (tab: string) => send({ type: "close", tab }),
    history: (delta: -1 | 1) => onTab((tab) => ({ type: "history", tab, delta })),
    reload: () => onTab((tab) => ({ type: "reload", tab })),
    stop: () => onTab((tab) => ({ type: "stop", tab })),
    tap(x: number, y: number) {
      const at = { type: "mouse", x, y, modifiers: 0 } as const;
      input({ ...at, action: "move", button: "none", buttons: 0, clicks: 0 });
      input({ ...at, action: "down", button: "left", buttons: 1, clicks: 1 });
      input({ ...at, action: "up", button: "left", buttons: 0, clicks: 1 });
    },
    scroll: (x: number, y: number, dx: number, dy: number) =>
      input({ type: "wheel", x, y, dx, dy, modifiers: 0 }),
    type(before: string, after: string) {
      const { removed, added } = changeOf(before, after);
      for (let i = 0; i < removed; i++) press("Backspace");
      if (added) input({ type: "text", text: added });
    },
    press,
    choose(index: number | null) {
      show({ menu: undefined });
      input({ type: "option", index });
    },
    answerPage: (accept: boolean, value?: string) =>
      onTab((tab) => ({ type: "dialog", tab, accept, value })),
    answerAgent(allow: boolean, always = false) {
      const { ask } = view.state;
      if (ask) send({ type: "answer", thread, id: ask.id, allow, always });
    },
    stopAgent: (stopped: boolean) => send({ type: "agent", thread, stopped }),
  };
}
export type OpenBrowser = ReturnType<typeof browserOf>;
