import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Scope, Semaphore } from "effect";
import type { Database } from "bun:sqlite";
import type { ServerWebSocket, WebSocketHandler } from "bun";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  BrowserError,
  browserError,
  browserIO,
  ChromiumLauncher,
  nativeLauncher,
  startChromium,
  type CdpEvent,
  type Chromium,
} from "./chromium";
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
  page?: Fiber.Fiber<Page, BrowserError>;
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
  gate: Semaphore.Semaphore;
};
/** The Chromium of a profile. Each needs its own, since one opens a single folder. */
type Engine = {
  folder: string;
  running?: Fiber.Fiber<{ chromium: Chromium; userAgent: string }, BrowserError>;
  idle?: Timer;
  scope?: Scope.Closeable;
  sessions: Map<string, { tab: Tab; page: Page }>;
  /** Pages asked for here, until their session arrives. It does so before or after the answer. */
  arrivals: Map<string, Deferred.Deferred<string, BrowserError>>;
  creating: Set<Deferred.Deferred<void>>;
  downloads: Set<string>;
  /** Holds the cookies of private tabs, only in memory. */
  hidden?: Fiber.Fiber<string, BrowserError>;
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
    keys?: boolean;
    mouse?: boolean;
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
  "clearProfile",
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
export type BrowserOptions = {
  db: Database;
  folder: string;
  token: string;
  ports: () => number[];
  /** What a new tab starts with. */
  defaults?: () => Pick<BrowserTab, "viewport" | "zoom" | "scheme" | "profile">;
  profileRemoved?: (id: string) => void;
  reveal?: (file: string) => void;
};
function makeBrowser(options: BrowserOptions, launcher: ChromiumLauncher["Service"]) {
  const { db, folder, token } = options;
  db.run("CREATE TABLE IF NOT EXISTS browserTabs(thread TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const owner = Scope.makeUnsafe("parallel");
  const sockets = new Set<BrowserSocket>();
  const signingIn = new Set<BrowserSocket>();
  const threads = new Map<string, Thread>();
  const engines = new Map<string, Engine>();
  let closed = false;
  /** How many pixels the window draws for one of the page. Frames come at the scale of the launch. */
  let scale = 1;
  /** The tab whose page last opened a window. A link with noopener does not name its opener. */
  let opener: { tab: Tab; at: number } | undefined;
  const files = downloads(folder + "-downloads", changed);
  const recent = recentPages(db);
  const profiles = browserProfiles(db);
  const clearing = new Set<string>();
  function engineOf(profile?: string) {
    const id = profile && profile !== privateProfile ? profile : "";
    let engine = engines.get(id);
    if (!engine) {
      engine = {
        folder: id ? join(folder + "-profiles", id) : folder,
        arrivals: new Map(),
        sessions: new Map(),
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
        gate: Semaphore.makeUnsafe(1),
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
  function releasePage(engine: Engine, session: string) {
    const active = engine.sessions.get(session);
    if (!active) return;
    engine.sessions.delete(session);
    for (const ack of active.tab.waitingFrames.splice(0)) ack();
    active.page.dispose();
  }
  function exited(engine: Engine, scope: Scope.Closeable, ready: boolean) {
    if (engine.scope !== scope) return;
    engine.running = engine.hidden = engine.scope = undefined;
    for (const id of engine.sessions.keys()) releasePage(engine, id);
    for (const wait of engine.arrivals.values())
      Deferred.doneUnsafe(wait, Effect.fail(new BrowserError({ message: "The browser closed" })));
    engine.arrivals.clear();
    if (closed || !ready) return;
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
  }
  const joinSession = <A>(fiber: Fiber.Fiber<A, BrowserError>) =>
    Fiber.await(fiber).pipe(
      Effect.flatMap((exit) =>
        Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
          ? Effect.fail(new BrowserError({ message: "The browser closed" }))
          : exit,
      ),
    );
  const browser = Effect.fn("BrowserSessions.browser")(function* (engine: Engine) {
    clearTimeout(engine.idle);
    if (clearing.has(engine.folder))
      return yield* new BrowserError({ message: "This profile is being cleared." });
    if (closed) return yield* new BrowserError({ message: "The browser closed" });
    if (engine.running) return yield* joinSession(engine.running);
    const scope = (engine.scope = yield* Scope.fork(owner));
    let ready = false;
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => exited(engine, scope, ready)),
    );
    const launch = startChromium(
      engine.folder,
      scale,
      (event) => {
        if (engine.scope === scope && !closed) received(engine, event);
      },
      () => {
        Effect.runFork(Scope.close(scope, Exit.void));
      },
      files.folder,
    ).pipe(
      Effect.provideService(ChromiumLauncher, launcher),
      Scope.provide(scope),
      Effect.tap(() =>
        Effect.sync(() => {
          ready = true;
        }),
      ),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    // A caller can stop waiting without interrupting another tab's startup.
    engine.running = yield* Effect.forkIn(launch, scope);
    return yield* joinSession(engine.running);
  });
  /** Where a new page of this tab goes. All private tabs share one place. */
  const contextOf = Effect.fn("BrowserSessions.privateContext")(function* (
    tab: Tab,
    engine: Engine,
    chromium: Chromium,
    scope: Scope.Scope,
  ) {
    if (tab.state.profile !== privateProfile) return;
    if (!engine.hidden) {
      const create = Effect.gen(function* () {
        const { browserContextId } = yield* browserIO(() =>
          chromium.send("Target.createBrowserContext"),
        );
        yield* browserIO(() => keepDownloads(chromium, browserContextId)).pipe(
          Effect.onError(() =>
            browserIO(() => chromium.send("Target.disposeBrowserContext", { browserContextId })).pipe(
              Effect.ignore,
            ),
          ),
        );
        return browserContextId as string;
      });
      const hidden = yield* Effect.forkIn(create, scope);
      engine.hidden = hidden;
      hidden.addObserver((exit) => {
        if (Exit.isFailure(exit) && engine.hidden === hidden) engine.hidden = undefined;
      });
    }
    return yield* joinSession(engine.hidden);
  });
  function received(engine: Engine, { method, params, sessionId }: CdpEvent) {
    if (sessionId) {
      const at = engine.sessions.get(sessionId);
      if (at && method === "Page.windowOpen") opener = { tab: at.tab, at: Date.now() };
      return at?.page.handle(method, params);
    }
    const byTarget = (id: string) => tabs().find((tab) => tab.target === id && homeOf(tab) === engine);
    switch (method) {
      case "Target.attachedToTarget":
        if (engine.scope)
          Effect.runSync(
            Effect.forkIn(
              arrived(engine, params.sessionId, params.targetInfo).pipe(Effect.ignore),
              engine.scope,
            ),
          );
        break;
      case "Target.targetDestroyed": {
        const tab = byTarget(params.targetId);
        if (tab) remove(tab);
        break;
      }
      case "Browser.downloadWillBegin": {
        const { frameId, guid, url, suggestedFilename } = params;
        const tab =
          byTarget(frameId) ??
          [...engine.sessions.values()].find(({ page }) => page.holds(frameId))?.tab;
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
    if (!engine?.running || !engine.scope) return;
    Effect.runSync(
      Effect.forkIn(
        joinSession(engine.running).pipe(
          Effect.flatMap(({ chromium }) =>
            browserIO(() => chromium.send("Browser.cancelDownload", { guid })),
          ),
          Effect.ignore,
        ),
        engine.scope,
      ),
    );
  }
  const arrived = Effect.fn("BrowserSessions.arrived")(function* (
    engine: Engine,
    session: string,
    info: { targetId: string; type: string; openerId?: string },
  ) {
    const scope = engine.scope;
    const { chromium, userAgent } = yield* browser(engine);
    yield* Effect.forEach([...engine.creating], (gate) => Deferred.await(gate), { discard: true });
    if (closed || !scope || engine.scope !== scope) return;
    const waiting = engine.arrivals.get(info.targetId);
    const resume = () => chromium.send("Runtime.runIfWaitingForDebugger", {}, session);
    if (waiting) return void Deferred.doneUnsafe(waiting, Effect.succeed(session));
    const from =
      info.type === "page"
        ? (tabs().find((tab) => tab.target && tab.target === info.openerId && homeOf(tab) === engine) ??
          (opener && homeOf(opener.tab) === engine && Date.now() - opener.at < 3000
            ? opener.tab
            : undefined))
        : undefined;
    if (!from) {
      yield* browserIO(resume);
      return yield* browserIO(() => chromium.send("Target.detachFromTarget", { sessionId: session }));
    }
    opener = undefined;
    const thread = threadOf(from.thread);
    if (thread.tabs.length >= maxTabs) {
      update(from, { notice: "The page tried to open another window. This thread has too many tabs." });
      return yield* browserIO(() => chromium.send("Target.closeTarget", { targetId: info.targetId }));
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
    tab.page = yield* Effect.forkIn(
      connect(engine, chromium, tab, info.targetId, session, userAgent),
      scope,
    );
    changed(from.thread);
    yield* joinSession(tab.page).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          tab.page = undefined;
          update(tab, { loading: false, error: error.message });
        }),
      ),
    );
  });
  const connect = Effect.fn("BrowserSessions.connect")(function* (
    engine: Engine,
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
        if (settled && title && !loading && !error && page.committedUrl === url)
          recent.visit(url, title);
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
      recording(kind) {
        const ws = viewers(tab).find(
          ({ data }) =>
            data.recording?.tab === tab.state.id &&
            (kind === "key" ? data.recording.keys : data.recording.mouse),
        );
        const recording = ws?.data.recording;
        if (!ws || !recording) return;
        return (input) => {
          if (ws.data.recording === recording)
            send(ws, { type: "recordingInput", tab: tab.state.id, input });
        };
      },
      options: (menu) => {
        for (const ws of viewers(tab)) send(ws, { type: "options", tab: tab.state.id, menu });
      },
      cursor: (cursor) => {
        for (const ws of viewers(tab)) send(ws, { type: "cursor", cursor });
      },
    });
    engine.sessions.set(session, { tab, page });
    const setup = Effect.gen(function* () {
      const ready = yield* Effect.forkChild(page.setupEffect(userAgent), { startImmediately: true });
      if (tab.state.scheme !== "system") void page.scheme(tab.state.scheme).catch(() => {});
      void chromium.send("Runtime.runIfWaitingForDebugger", {}, session).catch(() => {});
      yield* Fiber.join(ready);
      yield* page.shape({ zoom: tab.state.zoom, room: tab.state.viewport });
      return page;
    });
    return yield* setup.pipe(
      Effect.onError(() =>
        Effect.gen(function* () {
          if (engine.sessions.get(session)?.page !== page) return;
          releasePage(engine, session);
          tab.target = undefined;
          if (!closed)
            yield* browserIO(() => chromium.send("Target.closeTarget", { targetId: target })).pipe(
              Effect.ignore,
            );
        }),
      ),
    );
  });
  const openPage = Effect.fn("BrowserSessions.openPage")(function* (tab: Tab) {
    const engine = homeOf(tab);
    const { creating, arrivals } = engine;
    const { chromium, userAgent } = yield* browser(engine);
    const scope = engine.scope;
    if (closed || !scope) return yield* new BrowserError({ message: "The browser closed" });
    const stillOpen = () => threads.get(tab.thread)?.tabs.includes(tab);
    if (!stillOpen()) return yield* new BrowserError({ message: "This tab was closed." });
    const browserContextId = yield* contextOf(tab, engine, chromium, scope);
    if (!stillOpen()) return yield* new BrowserError({ message: "This tab was closed." });
    // Target.attachedToTarget may arrive before createTarget returns. Publish its
    // Deferred before letting any waiting attachment inspect the new target.
    const gate = yield* Deferred.make<void>();
    creating.add(gate);
    const arrival = yield* Deferred.make<string, BrowserError>();
    const create = Effect.gen(function* () {
      const { targetId } = yield* browserIO(() =>
        chromium.send("Target.createTarget", {
          url: "about:blank",
          newWindow: true,
          browserContextId,
        }),
      );
      if (closed || engine.scope !== scope)
        return yield* new BrowserError({ message: "The browser closed" });
      // A caller may have closed a new tab while createTarget was in flight.
      if (!stillOpen()) {
        yield* browserIO(() => chromium.send("Target.closeTarget", { targetId })).pipe(Effect.ignore);
        return yield* new BrowserError({ message: "This tab was closed." });
      }
      tab.target = targetId;
      arrivals.set(targetId, arrival);
      return targetId as string;
    });
    const targetId = yield* create.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          creating.delete(gate);
          Deferred.doneUnsafe(gate, Effect.void);
        }),
      ),
    );
    const session = yield* Deferred.await(arrival).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (arrivals.get(targetId) === arrival) arrivals.delete(targetId);
        }),
      ),
    );
    if (closed || engine.scope !== scope)
      return yield* new BrowserError({ message: "The browser closed" });
    if (!stillOpen()) return yield* new BrowserError({ message: "This tab was closed." });
    return yield* connect(engine, chromium, tab, targetId, session, userAgent);
  });
  /** The live page of a tab. A tab from an earlier session opens its address again. */
  const liveEffect = Effect.fn("BrowserSessions.live")(function* (
    tab: Tab,
    signal?: AbortSignal,
    restore = true,
  ) {
    // A profile may be shared. Cancel only this caller's wait for the process so
    // a stopped action cannot create a new target after a delayed launch.
    if (signal && !tab.page) yield* browser(homeOf(tab));
    if (signal?.aborted) return yield* new BrowserError({ message: "The browser action was stopped." });
    if (tab.page) return yield* joinSession(tab.page);
    const opening = yield* Effect.forkIn(openPage(tab), owner);
    tab.page = opening;
    opening.addObserver((exit) => {
      if (closed || tab.page !== opening) return;
      if (Exit.isFailure(exit)) {
        tab.page = undefined;
        if (threads.get(tab.thread)?.tabs.includes(tab))
          update(tab, { loading: false, error: browserError(Cause.squash(exit.cause)).message });
        return;
      }
      const page = exit.value;
      if (!threads.get(tab.thread)?.tabs.includes(tab)) {
        const engine = homeOf(tab);
        for (const [id, at] of engine.sessions) if (at.page === page) releasePage(engine, id);
        return void Effect.runFork(closeTarget(tab));
      }
      // Only a restored tab gets automatic navigation. An agent's requested address
      // belongs to its cancellable step, never to the shared page acquisition.
      if (restore && !signal?.aborted && tab.state.url)
        void page.navigate(tab.state.url).catch(() => {});
    });
    return yield* joinSession(opening);
  });
  const live = (tab: Tab, signal?: AbortSignal) =>
    Effect.runPromise(liveEffect(tab, signal), { signal });
  const existing = (tab: Tab) => tab.page && Effect.runPromise(joinSession(tab.page));
  const closeTarget = Effect.fn("BrowserSessions.closeTarget")(
    function* (tab: Tab) {
      const { target } = tab;
      const { running } = homeOf(tab);
      if (!target || !running) return;
      const { chromium } = yield* joinSession(running);
      yield* browserIO(() => chromium.send("Target.closeTarget", { targetId: target }));
    },
    (effect) => Effect.ignore(effect),
  );
  /** Drops the cookies of private tabs. One that opens from now on starts with none. */
  const forgetPrivate = Effect.fn("BrowserSessions.forgetPrivate")(
    function* (engine: Engine) {
      const { hidden, running } = engine;
      engine.hidden = undefined;
      if (!hidden || !running) return;
      const { chromium } = yield* joinSession(running);
      const browserContextId = yield* joinSession(hidden);
      yield* browserIO(() => chromium.send("Target.disposeBrowserContext", { browserContextId }));
    },
    (effect) => Effect.ignore(effect),
  );
  const isPrivate = ({ state }: Tab) => state.profile === privateProfile;
  function remove(tab: Tab) {
    const thread = threadOf(tab.thread);
    const index = thread.tabs.indexOf(tab);
    if (index < 0) return;
    thread.tabs.splice(index, 1);
    if (thread.active === tab.state.id)
      thread.active = (thread.tabs[index] ?? thread.tabs[index - 1])?.state.id ?? null;
    const engine = homeOf(tab);
    const pending = tab.target && engine.arrivals.get(tab.target);
    if (pending)
      Deferred.doneUnsafe(pending, Effect.fail(new BrowserError({ message: "This tab was closed." })));
    for (const [id, at] of engine.sessions) if (at.tab === tab) releasePage(engine, id);
    if (thread.ask?.tab === tab.state.id) thread.answer?.(false, false);
    changed(tab.thread);
    Effect.runFork(closeTarget(tab));
    if (isPrivate(tab) && !tabs().some(isPrivate)) Effect.runFork(forgetPrivate(engine));
    if (!tabs().some((tab) => tab.page && homeOf(tab) === engine)) rest(engine);
  }
  /** Ends a browser without pages after a while. */
  function rest(engine: Engine) {
    clearTimeout(engine.idle);
    engine.idle = setTimeout(() => {
      if (files.running) return rest(engine);
      if (engine.scope) Effect.runFork(Scope.close(engine.scope, Exit.void));
    }, 30_000);
    engine.idle.unref();
  }
  async function clearProfile(id: string, deleting: boolean) {
    if (typeof id !== "string" || (deleting && !id)) throw Error("Unknown profile.");
    known(id);
    const engine = engineOf(id);
    if (clearing.has(engine.folder)) throw Error("This profile is being cleared.");
    // Private tabs use a separate context in the default profile's process.
    if (!id && tabs().some(isPrivate)) throw Error("Close private tabs before clearing Default.");
    clearing.add(engine.folder);
    try {
      for (const tab of tabs()) if (homeOf(tab) === engine) remove(tab);
      clearTimeout(engine.idle);
      if (engine.scope) await Effect.runPromise(Scope.close(engine.scope, Exit.void));
      await removeFolder(engine.folder).catch(() => {
        throw Error("The data of this profile is still in use. Try again in a moment.");
      });
      engines.delete(id);
      if (deleting) {
        profiles.remove(id);
        options.profileRemoved?.(id);
      }
    } finally {
      clearing.delete(engine.folder);
    }
  }
  function open(id: string, url?: string, profile?: string) {
    const thread = threadOf(id);
    if (thread.tabs.length >= maxTabs) throw Error("This thread has too many tabs. Close one first.");
    const defaults = options.defaults?.();
    if (profile === undefined && defaults?.profile && profiles.has(defaults.profile))
      profile = defaults.profile;
    if (clearing.size && clearing.has(engineOf(profile).folder))
      throw Error("This profile is being cleared.");
    const tab = newTab(id, { ...defaults, url: url ?? "", profile: profile || undefined });
    thread.tabs.push(tab);
    thread.active = tab.state.id;
    changed(id);
    return tab;
  }
  const goEffect = Effect.fn("BrowserSessions.go")(function* (tab: Tab, url: string) {
    if (!tab.page) {
      update(tab, { url, error: undefined, notice: undefined });
      yield* liveEffect(tab);
      for (const ws of viewers(tab)) yield* lookEffect(ws, { ...ws.data.view! });
      return;
    }
    const page = yield* joinSession(tab.page);
    yield* page.navigateEffect(url);
  });
  const go = (tab: Tab, url: string) => Effect.runPromise(goEffect(tab, url));
  const lookEffect = Effect.fn("BrowserSessions.look")(function* (
    ws: BrowserSocket,
    view: Session["view"],
  ) {
    const before = ws.data.view;
    ws.data.view = view;
    if (before && before.tab !== view?.tab) {
      const old = tabs().find((tab) => tab.state.id === before.tab);
      if (old && !viewers(old).length && old.page) {
        for (const ack of old.waitingFrames.splice(0)) ack();
        // A window that closed cannot take back the styles it tried out.
        yield* Effect.forkIn(
          joinSession(old.page).pipe(
            Effect.flatMap((page) =>
              Effect.all([page.castEffect(false), browserIO(() => page.mark({ do: "end" }))], {
                concurrency: "unbounded",
              }),
            ),
            Effect.ignore,
          ),
          owner,
        );
      }
    }
    if (!view) return;
    const tab = yield* Effect.try({ try: () => find(view.tab), catch: browserError });
    // A tab without an address shows the workbench's own start page.
    if (!tab.page && !tab.state.url) return;
    const page = yield* liveEffect(tab);
    if (ws.data.view !== view) return;
    yield* page.shape({ room: tab.state.viewport ?? view.size });
    if (ws.data.view !== view) return;
    // Another window that shows the page has to know its new size too.
    for (const ws of viewers(tab)) send(ws, { type: "viewing", tab: view.tab, ...page.drawn });
    if (page.casting && before?.tab === view.tab) return;
    for (const ack of tab.waitingFrames.splice(0)) ack();
    yield* page.castEffect(true);
  });
  const look = (ws: BrowserSocket, view: Session["view"]) => Effect.runPromise(lookEffect(ws, view));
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
      case "addProfile": {
        const profile = profiles.add(message.name);
        broadcast({ type: "profiles", profiles: profiles.list() });
        if (message.requestId)
          send(ws, { type: "profileResult", requestId: message.requestId, profile });
        return;
      }
      case "renameProfile":
        profiles.rename(message.profile, message.name);
        return broadcast({ type: "profiles", profiles: profiles.list() });
      case "clearProfile":
      case "removeProfile":
        await clearProfile(message.profile, message.type === "removeProfile");
        if (message.requestId) send(ws, { type: "profileResult", requestId: message.requestId });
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
        return (await existing(find(message.tab)))?.input(message.input);
      }
      case "history":
        return (await live(find(message.tab))).go(message.delta);
      case "reload": {
        const tab = find(message.tab);
        // After a failure the page itself is not at the address on show.
        if (tab.state.error || !tab.page) return go(tab, tab.state.url);
        update(tab, { notice: undefined });
        return void (await (await live(tab)).reload(message.hard));
      }
      case "zoom": {
        const tab = find(message.tab);
        update(tab, { zoom: nextZoom(tab.state.zoom, message.step) });
        await (await existing(tab))?.zoom(tab.state.zoom);
        return resized(tab);
      }
      case "find": {
        const { tab, query, step } = message;
        const page = await existing(find(tab));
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
        const page = await existing(find(tab));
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
        return void (await (await existing(tab))?.scheme(message.scheme));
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
        const { keys, mouse } = message;
        ws.data.recording = { tab, thread, url, file, since: Date.now(), sink, keys, mouse };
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
        const { chromium } = await Effect.runPromise(browser(engineOf(known(message.into))));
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
        await (
          await Effect.runPromise(browser(engineOf(known(message.into))))
        ).chromium.send("Storage.clearCookies");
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
  async function resized(tab: Tab, signal?: AbortSignal) {
    const page = tab.page && (await Effect.runPromise(joinSession(tab.page), { signal }));
    signal?.throwIfAborted();
    if (!page) return;
    const [viewer] = viewers(tab);
    const size = tab.state.viewport ?? viewer?.data.view?.size ?? defaultSize;
    await page.resize(size, signal);
    signal?.throwIfAborted();
    for (const ws of viewers(tab)) send(ws, { type: "viewing", tab: tab.state.id, ...page.drawn });
  }

  const websocket: WebSocketHandler<Session> = {
    maxPayloadLength: 1024 * 1024,
    idleTimeout: 0,
    open(ws) {
      if (closed) return ws.close(1001, "Closed");
      signingIn.add(ws);
      ws.data.timer = setTimeout(() => ws.close(1008, "Sign in timed out"), 5000);
    },
    message(ws, raw) {
      if (closed) return;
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
        signingIn.delete(ws);
        sockets.add(ws);
        if (message.scale > 1) scale = Math.min(3, message.scale);
        return send(ws, {
          type: "ready",
          device: ws.data.device !== undefined,
          available: launcher.available,
          threads: Object.fromEntries([...threads].map(([id, thread]) => [id, stateOf(id, thread)])),
          profiles: profiles.list(),
        });
      }
      request(ws, message).catch((error) => {
        const text = error instanceof Error ? error.message : String(error);
        // These are asked for in a dialog, which shows its own errors.
        if ("requestId" in message && message.requestId)
          send(ws, { type: "profileResult", requestId: message.requestId, error: text });
        else if (/signIn/i.test(message.type)) send(ws, { type: "signIns", status: text });
        else send(ws, { type: "error", message: text });
      });
    },
    close(ws) {
      clearTimeout(ws.data.timer);
      signingIn.delete(ws);
      if (!sockets.delete(ws)) return;
      void look(ws, undefined).catch(() => {});
      void finishRecording(ws).catch(() => {});
    },
  };

  /** Asks the user in the browser panel. Ends with the turn, or when the user takes over. */
  const approve = Effect.fn("BrowserSessions.approve")(function* (
    id: string,
    action: string,
    site: string,
    tab: Tab | undefined,
    signal: AbortSignal,
  ) {
    const thread = threadOf(id);
    if (thread.allowed.has(site)) return;
    if (signal.aborted) return yield* new BrowserError({ message: "The browser action was stopped." });
    const answer = yield* Deferred.make<boolean>();
    thread.ask = { id: crypto.randomUUID(), tab: tab?.state.id, action, site };
    thread.answer = (allow, always) => {
      if (Deferred.doneUnsafe(answer, Effect.succeed(allow)) && allow && always)
        thread.allowed.add(site);
    };
    const refuse = () => Deferred.doneUnsafe(answer, Effect.succeed(false));
    signal.addEventListener("abort", refuse);
    changed(id);
    broadcast({ type: "show", thread: id });
    const allowed = yield* Deferred.await(answer).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          signal.removeEventListener("abort", refuse);
          thread.ask = thread.answer = undefined;
          if (threads.get(id) === thread) changed(id);
        }),
      ),
    );
    if (!allowed)
      return yield* new BrowserError({ message: "The user did not allow this browser action." });
  });
  /** Steps in a thread never overlap. A failed or interrupted step releases its permit. */
  function stepEffect<T>(
    context: AgentContext,
    name: string | ((tab: Tab | undefined, signal: AbortSignal) => Promise<string>),
    kind: { act: boolean; url?: string; tab?: string },
    work: (tab: Tab | undefined, signal: AbortSignal) => Promise<T>,
  ) {
    const stopped = new BrowserError({ message: "The browser action was stopped." });
    return Effect.suspend(() => {
      const thread = threadOf(context.thread);
      return Effect.gen(function* () {
        if (closed || threads.get(context.thread) !== thread) return yield* stopped;
        if (thread.stopped)
          return yield* new BrowserError({
            message: "The user stopped browser control. Do not try again until they say so.",
          });
        const signal = context.signal
          ? AbortSignal.any([thread.halt.signal, context.signal])
          : thread.halt.signal;
        if (signal.aborted) return yield* stopped;
        const halted = Effect.callback<never, BrowserError>((resume) => {
          const halt = () => resume(Effect.fail(stopped));
          if (signal.aborted) return halt();
          signal.addEventListener("abort", halt);
          return Effect.sync(() => signal.removeEventListener("abort", halt));
        });
        const wanted = kind.tab ?? thread.active;
        const tab = thread.tabs.find((tab) => tab.state.id === wanted);
        if (kind.tab && !tab)
          return yield* new BrowserError({ message: "There is no such tab in this thread." });
        const label =
          typeof name === "string"
            ? name
            : yield* Effect.raceFirst(
                Effect.tryPromise({
                  try: (interrupted) => name(tab, AbortSignal.any([signal, interrupted])),
                  catch: browserError,
                }),
                halted,
              );
        if (signal.aborted) return yield* stopped;
        if (kind.act) {
          const site = siteOf(kind.url ?? tab?.state.url ?? "");
          const rule = pageActionRule(context.access, kind.url ?? tab?.state.url ?? "");
          if (rule === "deny")
            return yield* new BrowserError({
              message: "This turn is read-only, so it can look at pages and not use them.",
            });
          if (rule === "ask") {
            yield* approve(context.thread, label, site, tab, signal);
            if (!kind.url && siteOf(tab?.state.url ?? "") !== site)
              return yield* new BrowserError({
                message: "The page moved to another site while the user was asked. Read it again.",
              });
          }
        }
        if (signal.aborted) return yield* stopped;
        clearTimeout(thread.resting);
        thread.agent = label;
        changed(context.thread);
        // A Promise does not stop when its waiting fiber is interrupted. Signal the
        // operation, then wait for its cancellation cleanup before releasing the permit.
        let active: Promise<T> | undefined;
        return yield* Effect.tryPromise({
          try: (interrupted) => {
            const action = AbortSignal.any([signal, interrupted]);
            action.throwIfAborted();
            return (active = work(tab, action));
          },
          catch: (cause) => (signal.aborted ? stopped : browserError(cause)),
        }).pipe(
          Effect.onInterrupt(() =>
            Effect.promise(async () => {
              await active?.catch(() => {});
            }),
          ),
          Effect.raceFirst(halted),
          Effect.ensuring(
            Effect.sync(() => {
              if (closed || threads.get(context.thread) !== thread) return;
              thread.resting = setTimeout(() => {
                thread.agent = undefined;
                changed(context.thread);
              }, 2500);
            }),
          ),
        );
      }).pipe(thread.gate.withPermit);
    });
  }
  function step<T>(
    context: AgentContext,
    name: string | ((tab: Tab | undefined, signal: AbortSignal) => Promise<string>),
    kind: { act: boolean; url?: string; tab?: string },
    work: (tab: Tab | undefined, signal: AbortSignal) => Promise<T>,
  ) {
    return Effect.runPromise(stepEffect(context, name, kind, work));
  }
  const agent = {
    step,
    stepEffect,
    liveEffect,
    tabs: (id: string) => stateOf(id, threadOf(id)),
    live,
    logs: (tab: Tab) => tab.logs,
    /** The window that shows a tab records it, since only there is a picture that moves. */
    async record(tab: Tab, signal?: AbortSignal) {
      signal?.throwIfAborted();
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
      try {
        await within(promise, 5000, "The browser panel did not start to record.", signal);
      } finally {
        if (ws.data.started === resolve) ws.data.started = undefined;
      }
    },
    async stopRecording(tab: Tab, signal?: AbortSignal) {
      signal?.throwIfAborted();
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
      try {
        return await within(promise, 10_000, "The browser panel did not finish the video.", signal);
      } finally {
        if (ws.data.ended === resolve) ws.data.ended = undefined;
      }
    },
    async view(
      tab: Tab,
      size: Size | null | undefined,
      scheme: BrowserTab["scheme"] | undefined,
      signal?: AbortSignal,
    ) {
      signal?.throwIfAborted();
      if (size !== undefined) {
        update(tab, { viewport: size ?? undefined });
        await resized(tab, signal);
      }
      const page = await live(tab, signal);
      signal?.throwIfAborted();
      if (scheme) {
        update(tab, { scheme });
        await page.scheme(scheme, signal);
      }
      return page.size;
    },
    async open(id: string, url: string, tab: Tab | undefined, signal?: AbortSignal, floating?: boolean) {
      signal?.throwIfAborted();
      const address = webAddress(url);
      if (!address) throw Error("Only http and https pages open in the built-in browser.");
      const target = tab ?? open(id);
      broadcast({ type: "show", thread: id, floating });
      const visit = Effect.gen(function* () {
        const first = !target.page;
        const page = yield* liveEffect(target, signal, false);
        if (signal?.aborted || closed || !threads.get(id)?.tabs.includes(target))
          return yield* new BrowserError({ message: "The browser action was stopped." });
        yield* page.navigateEffect(address, signal);
        if (first) for (const ws of viewers(target)) yield* lookEffect(ws, { ...ws.data.view! });
      });
      try {
        await Effect.runPromise(visit, { signal });
      } catch (error) {
        if (
          signal?.aborted &&
          !tab &&
          !target.state.url &&
          !closed &&
          threads.get(id)?.tabs.includes(target)
        )
          remove(target);
        throw error;
      }
      return target;
    },
  };
  return {
    websocket,
    agent,
    download: files.file,
    recording: (path: string) => [...sockets].some((ws) => ws.data.recording?.file === path),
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
      if (closed) return;
      closed = true;
      // Register before flushing SQLite. Scope runs every finalizer, in reverse order,
      // and retains failures from both the flush and the independent release operations.
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* Effect.addFinalizer(() => Effect.sync(() => files.close()));
            yield* Effect.addFinalizer(() => Scope.close(owner, Exit.void));
            for (const engine of engines.values()) clearTimeout(engine.idle);
            const recordings: Promise<void>[] = [];
            yield* Effect.addFinalizer(() => Effect.promise(() => Promise.allSettled(recordings)));
            for (const ws of [...sockets].reverse())
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => {
                  recordings.push(finishRecording(ws));
                  ws.close(1001, "Closed");
                }),
              );
            for (const ws of [...signingIn].reverse())
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => {
                  clearTimeout(ws.data.timer);
                  signingIn.delete(ws);
                  ws.close(1001, "Closed");
                }),
              );
            for (const thread of threads.values())
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => {
                  clearTimeout(thread.resting);
                  thread.halt.abort();
                }),
              );
            yield* Effect.try({ try: save, catch: browserError });
          }),
        ),
      );
    },
  };
}

export class BrowserSessions extends Context.Service<BrowserSessions, ReturnType<typeof makeBrowser>>()(
  "w-code/BrowserSessions",
) {}

export const browserLayer = (options: BrowserOptions) =>
  Layer.effect(
    BrowserSessions,
    Effect.gen(function* () {
      const launcher = yield* ChromiumLauncher;
      return yield* Effect.acquireRelease(
        Effect.try({ try: () => makeBrowser(options, launcher), catch: browserError }),
        (sessions) => Effect.promise(() => sessions.close()),
      );
    }),
  );

export const browserService = (options: BrowserOptions) => makeBrowser(options, nativeLauncher());
