import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import type { IssueRef } from "@w-code/issues/types";
import type { PullRef } from "@w-code/pulls/model";
import type { AlertMode } from "@w-code/remote/types";
import type { About } from "./about";
import {
  computerLayer,
  PairedComputers,
  pairEffect,
  signOutEffect,
  type Computer,
  type Vault,
} from "./computers";
import type { PairingLink } from "./link";
import { reach, type Platform } from "./net";
import { openSession, type Session, type View } from "./session";
import type { ShellRef } from "./shell";

/** What an alert carries: random ids, and nothing to act with. */
export type AlertData = { host: string; thread: string };
/** The phone's notifications. */
export type Alerts = {
  /** Asks the user where the system wants that, and answers with this app's push address. */
  address: () => Promise<string>;
  /** Tells about every alert the user taps, also about the one that started the app. */
  onTap: (open: (alert: AlertData) => void) => void | (() => void);
  /** Alerts this one says are on screen already are not shown. */
  hideWhile: (isShown: (alert: AlertData) => boolean) => void;
  dismiss: (is: (alert: AlertData) => boolean) => Promise<void>;
};
/** `host` is the computer a screen shows something of. */
export type Route =
  | { name: "threads" | "pair" | "settings" | "pulls" | "issues" | "tasks" | "usage" }
  | { name: "task"; host: string; id: string }
  /** Without `id`, the form is for a new task. */
  | { name: "editTask"; host: string; id?: string }
  | { name: "new"; host?: string; about?: About }
  | { name: "pull"; host: string; project: string; ref: PullRef }
  | { name: "issue"; host: string; project: string; ref: IssueRef }
  /** `message` is the one to open the thread at, counted from its first. */
  | { name: "thread"; host: string; id: string; message?: number }
  | { name: "changes" | "shells" | "browser"; host: string; id: string }
  | { name: "shell"; host: string; id: string; shell: ShellRef }
  /** `id` is the thread whose folder it is, and `path` starts there. */
  | { name: "files"; host: string; id: string; path: string }
  | { name: "file"; host: string; id: string; path: string; line?: number };
export type PhoneView = {
  /** False until the secure storage was read. */
  loaded: boolean;
  computers: Computer[];
  /** One for each computer, in their order. */
  sessions: Session[];
  /** The computer the list of threads is limited to. */
  only?: string;
  /** The open screens, the one on top last. */
  stack: Route[];
  notice: string;
  /** Whether a computer sends alerts, once this phone has asked it for them. */
  alertModes: Record<string, AlertMode>;
};
/** A computer with what it shows right now. */
export type Open = { session: Session; view: View };

class AlertError extends Data.TaggedError("AlertError")<{ cause: unknown }> {
  override get message() {
    return this.cause instanceof Error ? this.cause.message : "Could not update alerts.";
  }
}
const notify = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (cause) => new AlertError({ cause }) });

/** The app without its interface: the paired computers, the open one, and where the user is. */
export function openPhone(deps: { vault: Vault; platform: Platform; alerts: Alerts; name: string }) {
  const { platform, alerts } = deps;
  const runtime = ManagedRuntime.make(computerLayer(deps.vault));
  let closed = false;
  const watchers = new Set<() => void>();
  let view: PhoneView = {
    loaded: false,
    computers: [],
    sessions: [],
    stack: [{ name: "threads" }],
    notice: "",
    alertModes: {},
  };
  const show = (change: Partial<PhoneView>) => {
    view = { ...view, ...change };
    for (const watcher of [...watchers]) watcher();
  };
  const find = (id: string) => view.computers.find((computer) => computer.id === id);

  const sessionOf = (id: string) => view.sessions.find(({ computer }) => computer.id === id);

  // Every computer changes on its own, and the list of all threads shows them together.
  let open: Open[] = [];
  const lists = new Set<() => void>();
  function gather() {
    open = view.sessions.map((session) => {
      const now = session.get();
      const before = open.find((item) => item.session === session);
      return before?.view === now ? before : { session, view: now };
    });
    for (const watcher of [...lists]) watcher();
  }
  /** Connects to the computers that have no session yet, and leaves the ones that are gone. */
  function connect(computers: Computer[]) {
    const kept = new Set(computers.map(({ id }) => id));
    for (const session of view.sessions) if (!kept.has(session.computer.id)) session.close();
    show({ computers, sessions: computers.map((item) => sessionOf(item.id) ?? begin(item)) });
    gather();
  }
  function begin(computer: Computer) {
    const { id } = computer;
    const session = openSession(computer, reach(computer, platform), {
      ended: () => {
        runtime.runFork(
          ended(computer).pipe(
            Effect.catch(() =>
              Effect.sync(() => {
                show({ notice: "This phone's secure storage could not be updated." });
              }),
            ),
          ),
        );
      },
    });
    let asked = false;
    session.watch(() => {
      gather();
      if (asked || session.get().phase !== "ready") return;
      asked = true;
      // The push address can change, for instance after a restore.
      if (find(id)?.alerts) runtime.runFork(askForAlerts(session).pipe(Effect.ignore));
    });
    return session;
  }
  /** Asks a computer for alerts, and learns whether it sends any. */
  const askForAlerts = Effect.fn("Phone.askForAlerts")(function* (session: Session) {
    const token = yield* notify(() => alerts.address());
    const { mode } = yield* notify(() => session.call("phoneAlerts", { type: "on", token }));
    const { id } = session.computer;
    if (sessionOf(id) === session) show({ alertModes: { ...view.alertModes, [id]: mode } });
  });
  const dismiss = (matches: (alert: AlertData) => boolean) =>
    notify(() => alerts.dismiss(matches)).pipe(Effect.ignore);
  /** Takes everything about a computer off this phone. */
  const forget = Effect.fn("Phone.forget")(function* (computer: Computer) {
    const store = yield* PairedComputers;
    const computers = yield* store.remove(computer.id);
    yield* dismiss(({ host }) => host === computer.id);
    const { [computer.id]: _, ...alertModes } = view.alertModes;
    const wasOpen = view.stack.some((route) => "host" in route && route.host === computer.id);
    show({
      alertModes,
      only: view.only === computer.id ? undefined : view.only,
      ...((wasOpen || !computers.length) && { stack: [{ name: "threads" }] }),
    });
    connect(computers);
  });
  const ended = Effect.fn("Phone.ended")(function* (computer: Computer) {
    yield* forget(computer);
    show({ notice: computer.label + " ended this phone's access. Pair again to use it." });
  });

  // A tap can start the app, before the storage was read.
  let tapped: AlertData | undefined;
  function openAlert(alert: AlertData) {
    if (closed) return;
    if (!view.loaded) {
      tapped = alert;
      return;
    }
    if (!find(alert.host)) return;
    show({ stack: [{ name: "threads" }, { name: "thread", host: alert.host, id: alert.thread }] });
    runtime.runFork(dismiss(({ thread }) => thread === alert.thread));
  }
  const untap = alerts.onTap(openAlert);
  Effect.runSync(
    Scope.addFinalizer(
      runtime.scope,
      Effect.sync(() => {
        untap?.();
        for (const session of view.sessions) session.close();
        watchers.clear();
        lists.clear();
      }),
    ),
  );
  alerts.hideWhile(({ host, thread }) => {
    const top = view.stack.at(-1);
    return !closed && top?.name === "thread" && top.host === host && top.id === thread;
  });
  const loading = runtime
    .runPromiseExit(
      PairedComputers.use((store) => store.list()).pipe(
        Effect.match({
          onSuccess(computers) {
            connect(computers);
            show({ loaded: true });
            if (tapped) openAlert(tapped);
          },
          onFailure: () =>
            show({ loaded: true, notice: "This phone's secure storage could not be read." }),
        }),
      ),
    )
    .then(() => {});
  const add = Effect.fn("Phone.add")(function* (link: PairingLink) {
    const store = yield* PairedComputers;
    const computer = yield* pairEffect(link, deps.name, platform);
    const before = find(computer.id);
    const computers = yield* store.save({ ...computer, alerts: before?.alerts });
    sessionOf(computer.id)?.close();
    show({
      sessions: view.sessions.filter((session) => session.computer.id !== computer.id),
      notice: "",
      stack: [{ name: "threads" }],
    });
    connect(computers);
    // The computer would go on listing the session this one replaces.
    if (before) yield* signOutEffect(before, platform).pipe(Effect.ignore);
  });
  const signOut = Effect.fn("Phone.signOut")(function* (id: string) {
    const computer = find(id);
    if (!computer) return;
    // Or it would report the end of its access as news.
    sessionOf(id)?.close();
    const isTold = yield* signOutEffect(computer, platform).pipe(
      Effect.match({
        onSuccess: ({ status }) => status === 200 || status === 204 || status === 401,
        onFailure: () => false,
      }),
    );
    yield* forget(computer);
    if (!isTold)
      show({
        notice: `${computer.label} could not be reached. Remove this phone there too, under Sharing & access.`,
      });
  });
  const setAlerts = Effect.fn("Phone.setAlerts")(function* (id: string, on: boolean) {
    const session = sessionOf(id);
    const computer = find(id);
    if (!session || !computer) return;
    if (on) yield* askForAlerts(session);
    else {
      yield* notify(() => session.call("phoneAlerts", { type: "off" }));
      const { [id]: _, ...alertModes } = view.alertModes;
      show({ alertModes });
    }
    const store = yield* PairedComputers;
    show({ computers: yield* store.save({ ...computer, alerts: on }) });
  });

  return {
    get: () => view,
    watch(watcher: () => void) {
      watchers.add(watcher);
      return () => void watchers.delete(watcher);
    },
    loading,
    /** The computers with their threads, for the screens that show several. */
    all: {
      get: () => open,
      watch(watcher: () => void) {
        lists.add(watcher);
        return () => void lists.delete(watcher);
      },
    },
    /** Limits the list of threads to one computer, or shows all again. */
    show: (only?: string) => show({ only, stack: [{ name: "threads" }] }),
    go(route: Route) {
      show({ stack: [...view.stack, route] });
      if (route.name === "thread") runtime.runFork(dismiss(({ thread }) => thread === route.id));
    },
    /** Puts a screen in place of the one on top. */
    swap: (route: Route) => show({ stack: [...view.stack.slice(0, -1), route] }),
    /** False when there is nothing to go back to. */
    back() {
      if (view.stack.length < 2) return false;
      show({ stack: view.stack.slice(0, -1) });
      return true;
    },
    clearNotice: () => show({ notice: "" }),
    add: (link: PairingLink) => runtime.runPromise(add(link)),
    signOut: (id: string) => runtime.runPromise(signOut(id)),
    setAlerts: (id: string, on: boolean) => runtime.runPromise(setAlerts(id, on)),
    pause: () => view.sessions.forEach((session) => session.pause()),
    resume: () => view.sessions.forEach((session) => session.resume()),
    close() {
      if (closed) return;
      closed = true;
      void runtime.dispose();
    },
  };
}
export type Phone = ReturnType<typeof openPhone>;
