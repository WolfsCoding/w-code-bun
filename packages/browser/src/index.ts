import type { Database } from "bun:sqlite";
import type { ServerWebSocket, WebSocketHandler } from "bun";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { findChromium, launchChromium, type CdpEvent, type Chromium } from "./chromium";
import { createPage, defaultSize, within, type Page } from "./page";
import { downloads } from "./downloads";
import { browserProfiles } from "./profiles";
import { recentPages } from "./recent";
import { removeFolder } from "./removeFolder";
import { localServers } from "./servers";
import { signInCookies, signInProfiles, signInSites } from "./signIns";
import {
  addressOf,
  nextZoom,
  pageActionRule,
  privateProfile,
  siteOf,
  validSize,
  webAddress,
  type BrowserEvent,
  type BrowserRequest,
  type BrowserTab,
  type LogEntry,
  type Recording,
  type Size,
  type ThreadBrowser,
} from "./types";
import type { RunAccess } from "@w-code/agents/access";

type Tab = {
  thread: string;
  state: BrowserTab;
  logs: LogEntry[];
  target?: string;
  /** A tab saved in an earlier session has no page until someone looks at it. */
  page?: Promise<Page>;
  waitingFrames: (() => void)[];
};
type Thread = {
  tabs: Tab[];
  active: string | null;
  agent?: string;
  /** Runs out a moment after the last step, so the bar does not blink between two. */
  resting?: Timer;
  stopped: boolean;
  ask?: ThreadBrowser["ask"];
  recording?: Recording;
  answer?: (allow: boolean, always: boolean) => void;
  /** Sites the user always allows here. Kept for this session only. */
  allowed: Set<string>;
  halt: AbortController;
  queue: Promise<unknown>;
};
/** The Chromium of a profile. Each needs its own, since one opens a single folder. */
type Engine = {
  folder: string;
  running?: Promise<{ chromium: Chromium; userAgent: string }>;
  idle?: Timer;
  /** Pages asked for here, until their session arrives. It does so before or after the answer. */
  arrivals: Map<string, PromiseWithResolvers<string>>;
  creating: Set<Promise<unknown>>;
  downloads: Set<string>;
  /** Holds the cookies of private tabs, only in memory. */
  hidden?: Promise<string>;
};
type Saved = Pick<ThreadBrowser, "active"> & {
  tabs: Pick<BrowserTab, "id" | "url" | "title" | "viewport" | "zoom" | "scheme" | "profile">[];
};
type Session = {
  /** Set for a paired device, which the gateway signed in before it opened the socket. */
  device?: string;
  timer?: Timer;
  view?: { tab: string; size: Size };
  console?: string;
  recording?: {
    tab: string;
    thread: string;
    url: string;
    file: string;
    since: number;
    sink: Bun.FileSink;
  };
  /** Tell an agent that waits for its video to start or end. */
  started?: () => void;
  ended?: (recording: Recording) => void;
};
export type BrowserSocket = ServerWebSocket<Session>;
export type AgentContext = { thread: string; access: RunAccess; signal?: AbortSignal };
/** What reads other browsers of this computer, or opens something on its screen. */
const hostOnly = new Set<BrowserRequest["type"]>([
  "signIns",
  "signInSites",
  "importSignIns",
  "clearSignIns",
  "revealRecording",
]);
const maxTabs = 20;
const maxLogs = 200;

export type BrowserService = ReturnType<typeof browserService>;
/**
 * The pages of every thread, in a Chromium of our own that starts with the first page. `folder`
 * holds its cookies and storage. Videos, downloads and the user's other profiles go to folders next
 * to it. `ports` are the app's own, which are not offered as dev servers.
 */
export function browserService(options: {
  db: Database;
  folder: string;
  token: string;
  ports: () => number[];
  /** What a new tab starts with. */
  defaults?: () => Pick<BrowserTab, "viewport" | "zoom" | "scheme">;
  reveal?: (file: string) => void;
}) {
  const { db, folder, token } = options;
  db.run("CREATE TABLE IF NOT EXISTS browserTabs(thread TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const program = findChromium();
  const sockets = new Set<BrowserSocket>();
  const threads = new Map<string, Thread>();
  const engines = new Map<string, Engine>();
  let closed = false;
  /** How many pixels the window draws for one of the page. Frames come at the scale of the launch. */
  let scale = 1;
  const sessions = new Map<string, { tab: Tab; page: Page }>();
  /** The tab whose page last opened a window. A link with noopener does not name its opener. */
  let opener: { tab: Tab; at: number } | undefined;
  const files = downloads(folder + "-downloads", changed);
  const recent = recentPages(db);
  const profiles = browserProfiles(db);
  function engineOf(profile?: string) {
    const id = profile && profile !== privateProfile ? profile : "";
    let engine = engines.get(id);
    if (!engine) {
      engine = {
        folder: id ? join(folder + "-profiles", id) : folder,
        arrivals: new Map(),
        creating: new Set(),
        downloads: new Set(),
      };
      engines.set(id, engine);
    }
    return engine;
  }
  /** A profile somebody asks for. Its id becomes a path, so only one we made will do. */
  function known(profile?: string) {
    if (profile && !profiles.has(profile)) throw Error("This profile was removed.");
    return profile;
  }
  const homeOf = (tab: Tab) => engineOf(tab.state.profile);

  for (const { thread, data } of db.query("SELECT * FROM browserTabs").all() as {
    thread: string;
    data: string;
  }[]) {
    const saved = JSON.parse(data) as Saved;
    const entry = threadOf(thread);
    entry.active = saved.active;
    entry.tabs = saved.tabs.map((tab) => newTab(thread, tab));
  }
  function threadOf(id: string) {
    let thread = threads.get(id);
    if (!thread) {
      thread = {
        tabs: [],
        active: null,
        stopped: false,
        allowed: new Set(),
        halt: new AbortController(),
        queue: Promise.resolve(),
      };
      threads.set(id, thread);
    }
    return thread;
  }
  function newTab(thread: string, state: Partial<BrowserTab>): Tab {
    return {
      thread,
      logs: [],
      waitingFrames: [],
      state: {
        id: crypto.randomUUID(),
        url: "",
        title: "",
        loading: false,
        back: false,
        forward: false,
        zoom: 1,
        scheme: "system",
        errors: 0,
        ...state,
      },
    };
  }
  const tabs = () => [...threads.values()].flatMap((thread) => thread.tabs);
  function find(id: string) {
    const tab = tabs().find((tab) => tab.state.id === id);
    if (!tab) throw Error("This tab was closed.");
    return tab;
  }

  const send = (ws: BrowserSocket, event: BrowserEvent) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(event));
  };
  const broadcast = (event: BrowserEvent) => sockets.forEach((ws) => send(ws, event));
  const viewers = (tab: Tab) => [...sockets].filter((ws) => ws.data.view?.tab === tab.state.id);
  const stateOf = (
    id: string,
    { tabs, active, agent, stopped, ask, recording }: Thread,
  ): ThreadBrowser => ({
    tabs: tabs.map((tab) => tab.state),
    active,
    agent,
    stopped,
    ask,
    recording,
    downloads: files.list(id),
  });
  const unsaved = new Set<string>();
  let saving: Timer | undefined;
  function save() {
    clearTimeout(saving);
    saving = undefined;
    for (const id of unsaved) {
      const thread = threadOf(id);
      const tabs = thread.tabs.filter(({ state }) => state.profile !== privateProfile);
      const active = (tabs.find(({ state }) => state.id === thread.active) ?? tabs.at(-1))?.state.id;
      if (!tabs.length) db.run("DELETE FROM browserTabs WHERE thread=?", [id]);
      else
        db.run("INSERT OR REPLACE INTO browserTabs VALUES (?,?)", [
          id,
          JSON.stringify({
            active: active ?? null,
            tabs: tabs.map(({ state: { id, url, title, viewport, zoom, scheme, profile } }) => ({
              id,
              url,
              title,
              viewport,
              zoom,
              scheme,
              profile,
            })),
          } satisfies Saved),
        ]);
    }
    unsaved.clear();
  }
  function changed(id: string) {
    if (closed) return;
    broadcast({ type: "thread", thread: id, state: stateOf(id, threadOf(id)) });
    unsaved.add(id);
    saving ??= setTimeout(save, 400);
  }
  function update(tab: Tab, patch: Partial<BrowserTab>) {
    tab.state = { ...tab.state, ...patch };
    changed(tab.thread);
  }

  const keepDownloads = (chromium: Chromium, browserContextId?: string) =>
    chromium.send("Browser.setDownloadBehavior", {
      behavior: "allowAndName",
      browserContextId,
      downloadPath: files.folder,
      eventsEnabled: true,
    });
  async function start(engine: Engine) {
    if (!program)
      throw Error(
        "The built-in browser needs Microsoft Edge, Google Chrome or Chromium. Install one of them.",
      );
    mkdirSync(engine.folder, { recursive: true, mode: 0o700 });
    const chromium = launchChromium(program, engine.folder, scale, (event) => received(engine, event));
    void chromium.exited.then(() => {
      engine.running = engine.hidden = undefined;
      for (const [id, { tab }] of sessions) if (homeOf(tab) === engine) sessions.delete(id);
      for (const wait of engine.arrivals.values()) wait.reject(Error("The browser closed"));
      engine.arrivals.clear();
      if (closed) return;
      files.interrupt(engine.downloads);
      engine.downloads.clear();
      for (const tab of tabs())
        if (tab.page && homeOf(tab) === engine) {
          tab.page = tab.target = undefined;
          update(tab, {
            loading: false,
            dialog: undefined,
            files: undefined,
            error: "The browser closed. Reload to start it again.",
          });
        }
    });
    const { userAgent } = await chromium.send("Browser.getVersion");
    await Promise.all([
      chromium.send("Target.setDiscoverTargets", { discover: true, filter: [{ type: "page" }] }),
      // A new page waits until it is set up, so its first request already has every setting.
      chromium.send("Target.setAutoAttach", {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
        filter: [{ type: "page" }],
      }),
      keepDownloads(chromium),
    ]);
    // A person reads these pages, so sites should not get the name of a browser without a window.
    return { chromium, userAgent: (userAgent as string).replaceAll("Headless", "") };
  }
  const browser = (engine: Engine) => {
    clearTimeout(engine.idle);
    return (engine.running ??= start(engine).catch((error) => {
      engine.running = undefined;
      throw error;
    }));
  };
  /** Where a new page of this tab goes. All private tabs share one place. */
  function contextOf(tab: Tab, engine: Engine, chromium: Chromium) {
    if (tab.state.profile !== privateProfile) return;
    return (engine.hidden ??= chromium
      .send("Target.createBrowserContext")
      .then(async ({ browserContextId }: { browserContextId: string }) => {
        await keepDownloads(chromium, browserContextId);
        return browserContextId;
      })
      .catch((error) => {
        engine.hidden = undefined;
        throw error;
      }));
  }
  function received(engine: Engine, { method, params, sessionId }: CdpEvent) {
    if (sessionId) {
      const at = sessions.get(sessionId);
      if (at && method === "Page.windowOpen") opener = { tab: at.tab, at: Date.now() };
      return at?.page.handle(method, params);
    }
    const byTarget = (id: string) => tabs().find((tab) => tab.target === id);
    switch (method) {
      case "Target.attachedToTarget":
        void arrived(engine, params.sessionId, params.targetInfo).catch(() => {});
        break;
      case "Target.targetDestroyed": {
        const tab = byTarget(params.targetId);
        if (tab) remove(tab);
        break;
      }
      case "Browser.downloadWillBegin": {
        const { frameId, guid, url, suggestedFilename } = params;
        const tab =
          byTarget(frameId) ?? [...sessions.values()].find(({ page }) => page.holds(frameId))?.tab;
        if (tab) update(tab, { loading: false });
        engine.downloads.add(guid);
        if (tab && files.begin(tab.thread, guid, url, String(suggestedFilename))) break;
        cancelDownload(guid);
        if (tab)
          update(tab, {
            notice: "The page tried to download another file. Save or discard the ones that wait first.",
          });
        break;
      }
      case "Browser.downloadProgress": {
        const { guid, state, receivedBytes, totalBytes } = params;
        if (!files.progress(guid, state, receivedBytes, totalBytes)) cancelDownload(guid);
      }
    }
  }
  function cancelDownload(guid: string) {
    const engine = [...engines.values()].find(({ downloads }) => downloads.has(guid));
    void engine?.running
      ?.then(({ chromium }) => chromium.send("Browser.cancelDownload", { guid }))
      .catch(() => {});
  }
  async function arrived(
    engine: Engine,
    session: string,
    info: { targetId: string; type: string; openerId?: string },
  ) {
    const { chromium, userAgent } = await browser(engine);
    await Promise.allSettled(engine.creating);
    const waiting = engine.arrivals.get(info.targetId);
    const resume = () => chromium.send("Runtime.runIfWaitingForDebugger", {}, session);
    if (waiting) return waiting.resolve(session);
    const from =
      info.type === "page"
        ? (tabs().find((tab) => tab.target && tab.target === info.openerId) ??
          (opener && Date.now() - opener.at < 3000 ? opener.tab : undefined))
        : undefined;
    if (!from) {
      await resume();
      return chromium.send("Target.detachFromTarget", { sessionId: session });
    }
    opener = undefined;
    const thread = threadOf(from.thread);
    if (thread.tabs.length >= maxTabs) {
      update(from, { notice: "The page tried to open another window. This thread has too many tabs." });
      return chromium.send("Target.closeTarget", { targetId: info.targetId });
    }
    const tab = newTab(from.thread, {
      viewport: from.state.viewport,
      zoom: from.state.zoom,
      scheme: from.state.scheme,
      profile: from.state.profile,
      loading: true,
    });
    thread.tabs.splice(thread.tabs.indexOf(from) + 1, 0, tab);
    thread.active = tab.state.id;
    tab.page = connect(chromium, tab, info.targetId, session, userAgent);
    changed(from.thread);
    await tab.page;
  }
  async function connect(
    chromium: Chromium,
    tab: Tab,
    target: string,
    session: string,
    userAgent: string,
  ) {
    tab.target = target;
    const page = createPage(chromium, session, target, {
      change(patch) {
        update(tab, patch);
        // The title comes before or after the page is loaded, and some pages change it later.
        const { loading, error, url, title, profile } = tab.state;
        if (profile === privateProfile) return;
        const settled = patch.title || patch.loading === false;
        if (settled && title && !loading && !error) recent.visit(url, title);
      },
      frame(image, ack) {
        const seen = viewers(tab).filter((ws) => ws.getBufferedAmount() < 8 * 1024 * 1024);
        if (!seen.length) return ack();
        tab.waitingFrames.push(ack);
        for (const ws of seen) ws.sendBinary(image);
      },
      log(entry) {
        tab.logs = [...tab.logs, entry].slice(-maxLogs);
        for (const ws of sockets)
          if (ws.data.console === tab.state.id)
            send(ws, { type: "console", tab: tab.state.id, entries: [entry], reset: false });
        if (entry.level === "error") update(tab, { errors: tab.state.errors + 1 });
      },
      pointer: (x, y, press) => {
        for (const ws of viewers(tab)) send(ws, { type: "pointer", tab: tab.state.id, x, y, press });
      },
      options: (menu) => {
        for (const ws of viewers(tab)) send(ws, { type: "options", tab: tab.state.id, menu });
      },
      cursor: (cursor) => {
        for (const ws of viewers(tab)) send(ws, { type: "cursor", cursor });
      },
    });
    sessions.set(session, { tab, page });
    const ready = page.setup(userAgent);
    if (tab.state.scheme !== "system") void page.scheme(tab.state.scheme).catch(() => {});
    void chromium.send("Runtime.runIfWaitingForDebugger", {}, session).catch(() => {});
    await ready;
    await page.zoom(tab.state.zoom);
    if (tab.state.viewport) await page.resize(tab.state.viewport);
    return page;
  }
  /** The live page of a tab. A tab from an earlier session opens its address again. */
  function live(tab: Tab) {
    if (tab.page) return tab.page;
    const opening = (async () => {
      const engine = homeOf(tab);
      const { creating, arrivals } = engine;
      const { chromium, userAgent } = await browser(engine);
      const browserContextId = await contextOf(tab, engine, chromium);
      // Pages in one window hide each other, and a hidden page paints nothing.
      const created = chromium
        .send("Target.createTarget", { url: "about:blank", newWindow: true, browserContextId })
        .then(({ targetId }: { targetId: string }) => {
          const { promise, resolve, reject } = Promise.withResolvers<string>();
          arrivals.set(targetId, { promise, resolve, reject });
          return { targetId, arrival: promise };
        });
      creating.add(created);
      const { targetId, arrival } = await created.finally(() => creating.delete(created));
      const session = await arrival.finally(() => arrivals.delete(targetId));
      return connect(chromium, tab, targetId, session, userAgent);
    })();
    tab.page = opening;
    opening.then(
      (page) => {
        if (!threadOf(tab.thread).tabs.includes(tab)) return void closeTarget(tab);
        if (tab.state.url) void page.navigate(tab.state.url).catch(() => {});
      },
      (error) => {
        if (tab.page === opening) tab.page = undefined;
        update(tab, { loading: false, error: error.message });
      },
    );
    return opening;
  }
  async function closeTarget(tab: Tab) {
    const { target } = tab;
    const { running } = homeOf(tab);
    if (!target || !running) return;
    const { chromium } = await running;
    await chromium.send("Target.closeTarget", { targetId: target }).catch(() => {});
  }
  /** Drops the cookies of private tabs. One that opens from now on starts with none. */
  async function forgetPrivate(engine: Engine) {
    const { hidden, running } = engine;
    engine.hidden = undefined;
    if (!hidden || !running) return;
    const { chromium } = await running;
    await chromium.send("Target.disposeBrowserContext", { browserContextId: await hidden });
  }
  const isPrivate = ({ state }: Tab) => state.profile === privateProfile;
  function remove(tab: Tab) {
    const thread = threadOf(tab.thread);
    const index = thread.tabs.indexOf(tab);
    if (index < 0) return;
    thread.tabs.splice(index, 1);
    if (thread.active === tab.state.id)
      thread.active = (thread.tabs[index] ?? thread.tabs[index - 1])?.state.id ?? null;
    for (const [id, at] of sessions) if (at.tab === tab) sessions.delete(id);
    if (thread.ask?.tab === tab.state.id) thread.answer?.(false, false);
    changed(tab.thread);
    const engine = homeOf(tab);
    void closeTarget(tab);
    if (isPrivate(tab) && !tabs().some(isPrivate)) void forgetPrivate(engine).catch(() => {});
    if (!tabs().some((tab) => tab.page && homeOf(tab) === engine)) rest(engine);
  }
  /** Ends a browser without pages after a while. */
  function rest(engine: Engine) {
    clearTimeout(engine.idle);
    engine.idle = setTimeout(() => {
      if (files.running) return rest(engine);
      void engine.running?.then(({ chromium }) => chromium.close());
    }, 30_000);
    engine.idle.unref();
  }
  async function removeProfile(id: string) {
    if (!profiles.has(id)) return;
    const engine = engineOf(id);
    for (const tab of tabs()) if (tab.state.profile === id) remove(tab);
    clearTimeout(engine.idle);
    const started = await engine.running?.catch(() => undefined);
    await started?.chromium.close();
    await removeFolder(engine.folder).catch(() => {
      throw Error("The data of this profile is still in use. Try again in a moment.");
    });
    engines.delete(id);
    profiles.remove(id);
  }
  function open(id: string, url?: string, profile?: string) {
    const thread = threadOf(id);
    if (thread.tabs.length >= maxTabs) throw Error("This thread has too many tabs. Close one first.");
    const tab = newTab(id, { ...options.defaults?.(), url: url ?? "", profile });
    thread.tabs.push(tab);
    thread.active = tab.state.id;
    changed(id);
    return tab;
  }
  async function go(tab: Tab, url: string) {
    // A tab without a page opens its address as soon as it has one.
    if (!tab.page) {
      update(tab, { url, error: undefined, notice: undefined });
      await live(tab);
      return show(tab);
    }
    await (await tab.page).navigate(url);
  }
  /** Starts the picture for the panels that already wait on this tab. */
  async function show(tab: Tab) {
    for (const ws of viewers(tab)) await look(ws, { ...ws.data.view! });
  }

  async function look(ws: BrowserSocket, view: Session["view"]) {
    const before = ws.data.view;
    ws.data.view = view;
    if (before && before.tab !== view?.tab) {
      const old = tabs().find((tab) => tab.state.id === before.tab);
      if (old && !viewers(old).length && old.page) {
        for (const ack of old.waitingFrames.splice(0)) ack();
        // A window that closed cannot take back the styles it tried out.
        void old.page
          .then((page) => Promise.all([page.cast(false), page.mark({ do: "end" })]))
          .catch(() => {});
      }
    }
    if (!view) return;
    const tab = find(view.tab);
    // A tab without an address shows the workbench's own start page.
    if (!tab.page && !tab.state.url) return;
    const page = await live(tab);
    if (ws.data.view !== view) return;
    await page.resize(tab.state.viewport ?? view.size);
    if (ws.data.view !== view) return;
    // Another window that shows the page has to know its new size too.
    for (const ws of viewers(tab)) send(ws, { type: "viewing", tab: view.tab, ...page.drawn });
    if (page.casting && before?.tab === view.tab) return;
    for (const ack of tab.waitingFrames.splice(0)) ack();
    await page.cast(true);
  }
  async function request(ws: BrowserSocket, message: BrowserRequest) {
    if (ws.data.device !== undefined && hostOnly.has(message.type))
      throw Error("Only W Code on that computer can do this.");
    switch (message.type) {
      case "ack": {
        const { view } = ws.data;
        if (view) find(view.tab).waitingFrames.shift()?.();
        return;
      }
      case "view": {
        const { tab, width, height } = message;
        const size = {
          width: Math.min(4096, Math.max(200, Math.round(width))),
          height: Math.min(4096, Math.max(200, Math.round(height))),
        };
        return look(ws, tab === null ? undefined : { tab, size });
      }
      case "new": {
        const url = message.url === undefined ? undefined : addressOf(message.url);
        if (message.url !== undefined && !url) throw Error("Only http and https pages open here.");
        const { profile } = message;
        return void open(message.thread, url, profile === privateProfile ? profile : known(profile));
      }
      case "addProfile":
        profiles.add(message.name);
        return broadcast({ type: "profiles", profiles: profiles.list() });
      case "renameProfile":
        profiles.rename(message.profile, message.name);
        return broadcast({ type: "profiles", profiles: profiles.list() });
      case "removeProfile":
        await removeProfile(message.profile);
        return broadcast({ type: "profiles", profiles: profiles.list() });
      case "close":
        return remove(find(message.tab));
      case "select": {
        const tab = find(message.tab);
        threadOf(tab.thread).active = message.tab;
        return changed(tab.thread);
      }
      case "go": {
        const url = addressOf(message.url);
        if (!url) throw Error("Only http and https pages open here.");
        return go(find(message.tab), url);
      }
      case "input": {
        const { page } = find(message.tab);
        return (await page)?.input(message.input);
      }
      case "history":
        return (await live(find(message.tab))).go(message.delta);
      case "reload": {
        const tab = find(message.tab);
        // After a failure the page itself is not at the address on show.
        if (tab.state.error || !tab.page) return go(tab, tab.state.url);
        update(tab, { notice: undefined });
        return void (await (await tab.page).reload(message.hard));
      }
      case "zoom": {
        const tab = find(message.tab);
        update(tab, { zoom: nextZoom(tab.state.zoom, message.step) });
        await (await tab.page)?.zoom(tab.state.zoom);
        return resized(tab);
      }
      case "find": {
        const { tab, query, step } = message;
        const page = await find(tab).page;
        if (page)
          send(ws, { type: "found", tab, query, ...(await page.find(query.slice(0, 200), step)) });
        return;
      }
      case "stop":
        return void (await (await live(find(message.tab))).stop());
      case "copy":
        return send(ws, { type: "clipboard", text: await (await live(find(message.tab))).copy() });
      case "mark": {
        const { tab, step } = message;
        const page = await find(tab).page;
        const marks = (await page?.mark(step).catch(() => null)) ?? null;
        if (step.do !== "end") send(ws, { type: "marks", tab, marks });
        return;
      }
      case "markup": {
        const { tab, areas } = message;
        const markup = await (await live(find(tab))).markup(areas);
        return send(ws, { type: "markup", tab, markup });
      }
      case "dialog":
        return void (await (await live(find(message.tab))).answer(message.accept, message.value));
      case "files":
        return (await live(find(message.tab))).files(message.paths);
      case "dropDownload":
        cancelDownload(message.id);
        return files.drop(message.id);
      case "viewport": {
        const tab = find(message.tab);
        if (message.size && !validSize(message.size))
          throw Error("Choose a size from 200 to 4096 pixels.");
        update(tab, { viewport: message.size ?? undefined });
        return resized(tab);
      }
      case "scheme": {
        const tab = find(message.tab);
        update(tab, { scheme: message.scheme });
        return void (await (await tab.page)?.scheme(message.scheme));
      }
      case "console": {
        ws.data.console = message.tab ?? undefined;
        if (message.tab)
          send(ws, { type: "console", tab: message.tab, entries: find(message.tab).logs, reset: true });
        return;
      }
      case "clearConsole": {
        const tab = find(message.tab);
        tab.logs = [];
        for (const socket of sockets)
          if (socket.data.console === message.tab)
            send(socket, { type: "console", tab: message.tab, entries: [], reset: true });
        return update(tab, { errors: 0 });
      }
      case "servers":
        return send(ws, { type: "servers", servers: await localServers(options.ports()) });
      case "recent":
        return send(ws, { type: "recent", pages: recent.list() });
      case "forgetRecent":
        recent.forget(message.url);
        return send(ws, { type: "recent", pages: recent.list() });
      case "screenshot": {
        const { tab } = message;
        const image = await (await live(find(tab))).picture();
        return send(ws, { type: "screenshot", tab, image });
      }
      case "record": {
        const { thread, state } = find(message.tab);
        const before = finishRecording(ws);
        const videos = folder + "-recordings";
        mkdirSync(videos, { recursive: true, mode: 0o700 });
        // Swedish writes a local time the way files sort.
        const time = new Date().toLocaleString("sv").replaceAll(":", "-");
        const file = join(videos, `Recording ${time}.${message.format === "mp4" ? "mp4" : "webm"}`);
        const sink = Bun.file(file).writer();
        const { id: tab, url } = state;
        ws.data.recording = { tab, thread, url, file, since: Date.now(), sink };
        ws.data.started?.();
        return before;
      }
      case "recorded":
        return finishRecording(ws);
      case "revealRecording": {
        const { recording } = threadOf(message.thread);
        if (recording) options.reveal?.(recording.file);
        return;
      }
      case "dismissRecording":
        threadOf(message.thread).recording = undefined;
        return changed(message.thread);
      case "signIns":
        return send(ws, { type: "signIns", profiles: signInProfiles() });
      case "signInSites":
        return send(ws, { type: "signIns", sites: signInSites(message.profile) });
      case "importSignIns": {
        const cookies = signInCookies(message.profile, message.sites);
        const { chromium } = await browser(engineOf(known(message.into)));
        // One by one, since Chromium refuses a whole list for one cookie it does not accept.
        const results = await Promise.allSettled(
          cookies.map((cookie) => chromium.send("Storage.setCookies", { cookies: [cookie] })),
        );
        const imported = results.filter((result) => result.status === "fulfilled").length;
        const refused = results.length - imported;
        const status =
          `${imported === 1 ? "1 cookie" : imported + " cookies"} imported. Reload a page to use ${imported === 1 ? "it" : "them"}.` +
          (refused ? ` The browser did not accept ${refused}.` : "");
        return send(ws, { type: "signIns", status });
      }
      case "clearSignIns":
        await (await browser(engineOf(known(message.into)))).chromium.send("Storage.clearCookies");
        return send(ws, {
          type: "signIns",
          status: `All cookies of ${message.into ? "this profile" : "the built-in browser"} are gone.`,
        });
      case "answer": {
        const thread = threadOf(message.thread);
        if (thread.ask?.id === message.id) thread.answer?.(message.allow, !!message.always);
        return;
      }
      case "agent": {
        const thread = threadOf(message.thread);
        thread.stopped = message.stopped;
        if (message.stopped) {
          thread.halt.abort();
          thread.halt = new AbortController();
        }
        return changed(message.thread);
      }
    }
  }
  async function finishRecording(ws: BrowserSocket) {
    const { recording } = ws.data;
    if (!recording) return;
    ws.data.recording = undefined;
    const { thread, url, file, since, sink } = recording;
    await sink.end();
    if (closed || !threads.has(thread)) return;
    const done = { file, url, seconds: Math.round((Date.now() - since) / 1000) };
    threadOf(thread).recording = done;
    ws.data.ended?.(done);
    changed(thread);
  }
  /** Fits a tab to its fixed size, or to the panel that shows it. */
  async function resized(tab: Tab) {
    const page = await tab.page;
    if (!page) return;
    const [viewer] = viewers(tab);
    const size = tab.state.viewport ?? viewer?.data.view?.size ?? defaultSize;
    await page.resize(size);
    for (const ws of viewers(tab)) send(ws, { type: "viewing", tab: tab.state.id, ...page.drawn });
  }

  const websocket: WebSocketHandler<Session> = {
    maxPayloadLength: 1024 * 1024,
    idleTimeout: 0,
    open(ws) {
      ws.data.timer = setTimeout(() => ws.close(1008, "Sign in timed out"), 5000);
    },
    message(ws, raw) {
      if (typeof raw !== "string") {
        if (sockets.has(ws)) ws.data.recording?.sink.write(raw);
        return;
      }
      let message: BrowserRequest;
      try {
        message = JSON.parse(raw);
      } catch {
        return ws.close(1008, "Browser request failed");
      }
      if (!sockets.has(ws)) {
        // The token travels in the first message, so it is in no address or log.
        const { device } = ws.data;
        if (message.type !== "open" || (device === undefined && message.token !== token))
          return ws.close(1008, "Not signed in");
        clearTimeout(ws.data.timer);
        sockets.add(ws);
        if (message.scale > 1) scale = Math.min(3, message.scale);
        return send(ws, {
          type: "ready",
          device: ws.data.device !== undefined,
          available: !!program,
          threads: Object.fromEntries([...threads].map(([id, thread]) => [id, stateOf(id, thread)])),
          profiles: profiles.list(),
        });
      }
      request(ws, message).catch((error) => {
        const text = error instanceof Error ? error.message : String(error);
        // These are asked for in a dialog, which shows its own errors.
        if (/signIn/i.test(message.type)) send(ws, { type: "signIns", status: text });
        else send(ws, { type: "error", message: text });
      });
    },
    close(ws) {
      clearTimeout(ws.data.timer);
      if (!sockets.delete(ws)) return;
      void look(ws, undefined).catch(() => {});
      void finishRecording(ws).catch(() => {});
    },
  };

  /** Asks the user in the browser panel. Ends with the turn, or when the user takes over. */
  async function approve(
    id: string,
    action: string,
    site: string,
    tab: Tab | undefined,
    signal: AbortSignal,
  ) {
    const thread = threadOf(id);
    if (thread.allowed.has(site)) return;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    thread.ask = { id: crypto.randomUUID(), tab: tab?.state.id, action, site };
    thread.answer = (allow, always) => {
      if (allow && always) thread.allowed.add(site);
      resolve(allow);
    };
    const refuse = () => resolve(false);
    signal.addEventListener("abort", refuse);
    changed(id);
    broadcast({ type: "show", thread: id });
    try {
      if (!(await promise)) throw Error("The user did not allow this browser action.");
    } finally {
      signal.removeEventListener("abort", refuse);
      thread.ask = thread.answer = undefined;
      changed(id);
    }
  }
  /**
   * Runs one agent step on a thread's browser. Steps of a thread never overlap. `act` steps
   * follow the permission mode, judged by the page they act on or, with `url`, the one they open.
   */
  function step<T>(
    context: AgentContext,
    name: string | ((tab: Tab | undefined) => Promise<string>),
    kind: { act: boolean; url?: string; tab?: string },
    work: (tab: Tab | undefined, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const thread = threadOf(context.thread);
    const next = thread.queue.then(async () => {
      if (thread.stopped)
        throw Error("The user stopped browser control. Do not try again until they say so.");
      const signal = context.signal
        ? AbortSignal.any([thread.halt.signal, context.signal])
        : thread.halt.signal;
      signal.throwIfAborted();
      const wanted = kind.tab ?? thread.active;
      const tab = thread.tabs.find((tab) => tab.state.id === wanted);
      if (kind.tab && !tab) throw Error("There is no such tab in this thread.");
      const label = typeof name === "string" ? name : await name(tab);
      if (kind.act) {
        const site = siteOf(kind.url ?? tab?.state.url ?? "");
        const rule = pageActionRule(context.access, kind.url ?? tab?.state.url ?? "");
        if (rule === "deny")
          throw Error("This turn is read-only, so it can look at pages and not use them.");
        if (rule === "ask") {
          await approve(context.thread, label, site, tab, signal);
          if (!kind.url && siteOf(tab?.state.url ?? "") !== site)
            throw Error("The page moved to another site while the user was asked. Read it again.");
        }
      }
      clearTimeout(thread.resting);
      thread.agent = label;
      changed(context.thread);
      const halted = Promise.withResolvers<never>();
      const halt = () => halted.reject(Error("The browser action was stopped."));
      halted.promise.catch(() => {});
      signal.addEventListener("abort", halt);
      try {
        signal.throwIfAborted();
        return await Promise.race([work(tab, signal), halted.promise]);
      } finally {
        signal.removeEventListener("abort", halt);
        thread.resting = setTimeout(() => {
          thread.agent = undefined;
          changed(context.thread);
        }, 2500);
      }
    });
    thread.queue = next.catch(() => {});
    return next;
  }
  const agent = {
    step,
    tabs: (id: string) => stateOf(id, threadOf(id)),
    live,
    logs: (tab: Tab) => tab.logs,
    /** The window that shows a tab records it, since only there is a picture that moves. */
    async record(tab: Tab) {
      if ([...sockets].some((ws) => ws.data.recording?.tab === tab.state.id))
        throw Error("This tab is already being recorded.");
      const [ws] = viewers(tab);
      if (!ws)
        throw Error(
          "Only a tab the user sees can be recorded. Ask them to open it in the browser panel.",
        );
      const { promise, resolve } = Promise.withResolvers<void>();
      ws.data.started = resolve;
      send(ws, { type: "recording", on: true });
      await within(promise, 5000, "The browser panel did not start to record.");
    },
    async stopRecording(tab: Tab) {
      const ws = [...sockets].find((ws) => ws.data.recording?.tab === tab.state.id);
      if (!ws) {
        // It ends by itself when the user shows another tab.
        const { recording } = threadOf(tab.thread);
        if (recording) return recording;
        throw Error("This tab is not being recorded.");
      }
      const { promise, resolve } = Promise.withResolvers<Recording>();
      ws.data.ended = resolve;
      send(ws, { type: "recording", on: false });
      return within(promise, 10_000, "The browser panel did not finish the video.");
    },
    async view(tab: Tab, size: Size | null | undefined, scheme: BrowserTab["scheme"] | undefined) {
      if (size !== undefined) {
        update(tab, { viewport: size ?? undefined });
        await resized(tab);
      }
      const page = await live(tab);
      if (scheme) {
        update(tab, { scheme });
        await page.scheme(scheme);
      }
      return page.size;
    },
    async open(id: string, url: string, tab: Tab | undefined) {
      const address = webAddress(url);
      if (!address) throw Error("Only http and https pages open in the built-in browser.");
      const target = tab ?? open(id);
      broadcast({ type: "show", thread: id });
      await go(target, address);
      return target;
    },
  };
  return {
    websocket,
    agent,
    download: files.file,
    /** Drops the tabs of a deleted thread. */
    forget(id: string) {
      const thread = threads.get(id);
      if (!thread) return;
      clearTimeout(thread.resting);
      thread.halt.abort();
      for (const { id: download } of files.list(id)) cancelDownload(download);
      files.forget(id);
      for (const tab of [...thread.tabs]) remove(tab);
      save();
      threads.delete(id);
    },
    async close() {
      closed = true;
      save();
      for (const thread of threads.values()) {
        clearTimeout(thread.resting);
        thread.halt.abort();
      }
      for (const ws of sockets) ws.close(1001, "Closed");
      await Promise.all(
        [...engines.values()].map(async ({ idle, running }) => {
          clearTimeout(idle);
          const started = await running?.catch(() => undefined);
          await started?.chromium.close();
        }),
      );
      files.close();
    },
  };
}
