import type { AlertMode } from "../../../../packages/remote/types";
import { computerStore, pair, signOut, type Computer, type Vault } from "./computers";
import type { PairingLink } from "./link";
import { reach, type Platform } from "./net";
import { openSession, type Session } from "./session";

/** What an alert carries: random ids, and nothing to act with. */
export type AlertData = { host: string; thread: string };
/** The phone's notifications. */
export type Alerts = {
  /** Asks the user where the system wants that, and answers with this app's push address. */
  address: () => Promise<string>;
  /** Tells about every alert the user taps, also about the one that started the app. */
  onTap: (open: (alert: AlertData) => void) => void;
  /** Alerts this one says are on screen already are not shown. */
  hideWhile: (isShown: (alert: AlertData) => boolean) => void;
  dismiss: (is: (alert: AlertData) => boolean) => Promise<void>;
};
export type Route =
  | { name: "threads" }
  | { name: "thread" | "changes"; id: string }
  | { name: "new" }
  | { name: "pair" }
  | { name: "settings" };
export type PhoneView = {
  /** False until the secure storage was read. */
  loaded: boolean;
  computers: Computer[];
  session?: Session;
  /** The open screens, the one on top last. */
  stack: Route[];
  notice: string;
  /** Whether the open computer sends alerts, once this phone has asked it for them. */
  alertMode?: AlertMode;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The app without its interface: the paired computers, the open one, and where the user is. */
export function openPhone(deps: { vault: Vault; platform: Platform; alerts: Alerts; name: string }) {
  const { platform, alerts } = deps;
  const store = computerStore(deps.vault);
  const watchers = new Set<() => void>();
  let view: PhoneView = { loaded: false, computers: [], stack: [{ name: "threads" }], notice: "" };
  const show = (change: Partial<PhoneView>) => {
    view = { ...view, ...change };
    for (const watcher of [...watchers]) watcher();
  };
  const find = (id: string) => view.computers.find((computer) => computer.id === id);

  function select(id: string, stack: Route[] = [{ name: "threads" }]) {
    const computer = find(id);
    if (!computer) return;
    if (view.session?.computer.id === id) return show({ stack });
    view.session?.close();
    const session = openSession(computer, reach(computer, platform), {
      ended: () => void ended(computer),
    });
    show({ session, stack, alertMode: undefined });
    let asked = false;
    session.watch(() => {
      if (asked || session.get().phase !== "ready") return;
      asked = true;
      // The push address can change, for instance after a restore.
      if (find(id)?.alerts) void askForAlerts(session).catch(() => {});
    });
  }
  /** Asks the open computer for alerts, and learns whether it sends any. */
  async function askForAlerts(session: Session) {
    const token = await alerts.address();
    const { mode } = await session.call("phoneAlerts", { type: "on", token });
    if (view.session === session) show({ alertMode: mode });
  }
  /** Takes everything about a computer off this phone. */
  async function forget(computer: Computer) {
    const computers = await store.remove(computer.id);
    await alerts.dismiss(({ host }) => host === computer.id).catch(() => {});
    const wasOpen = view.session?.computer.id === computer.id;
    if (wasOpen) view.session!.close();
    show({ computers, ...(wasOpen && { session: undefined, stack: [{ name: "threads" }] }) });
    if (wasOpen && computers[0]) select(computers[0].id);
  }
  async function ended(computer: Computer) {
    await forget(computer);
    show({ notice: computer.label + " ended this phone's access. Pair again to use it." });
  }

  // A tap can start the app, before the storage was read.
  let tapped: AlertData | undefined;
  function openAlert(alert: AlertData) {
    if (!view.loaded) {
      tapped = alert;
      return;
    }
    select(alert.host, [{ name: "threads" }, { name: "thread", id: alert.thread }]);
    void alerts.dismiss(({ thread }) => thread === alert.thread).catch(() => {});
  }
  alerts.onTap(openAlert);
  alerts.hideWhile(({ host, thread }) => {
    const top = view.stack.at(-1);
    return view.session?.computer.id === host && top?.name === "thread" && top.id === thread;
  });
  const loading = store.list().then(
    (computers) => {
      show({ loaded: true, computers });
      if (tapped && find(tapped.host)) openAlert(tapped);
      else if (computers[0]) select(computers[0].id);
    },
    () => show({ loaded: true, notice: "This phone's secure storage could not be read." }),
  );

  return {
    get: () => view,
    watch(watcher: () => void) {
      watchers.add(watcher);
      return () => void watchers.delete(watcher);
    },
    loading,
    select: (id: string) => select(id),
    go(route: Route) {
      show({ stack: [...view.stack, route] });
      if (route.name === "thread")
        void alerts.dismiss(({ thread }) => thread === route.id).catch(() => {});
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
    async add(link: PairingLink) {
      const computer = await pair(link, deps.name, platform);
      const before = find(computer.id);
      const computers = await store.save({ ...computer, alerts: before?.alerts });
      if (view.session?.computer.id === computer.id) {
        view.session.close();
        show({ session: undefined });
      }
      show({ computers, notice: "" });
      select(computer.id);
      // The computer would go on listing the session this one replaces.
      if (before) await signOut(before, platform).catch(() => {});
    },
    async signOut(id: string) {
      const computer = find(id);
      if (!computer) return;
      // Or it would report the end of its access as news.
      if (view.session?.computer.id === id) view.session.close();
      const isTold = await signOut(computer, platform).then(
        ({ status }) => status === 200 || status === 204 || status === 401,
        () => false,
      );
      await forget(computer);
      if (!isTold)
        show({
          notice: `${computer.label} could not be reached. Remove this phone there too, under Sharing & access.`,
        });
    },
    /** Turns alerts from the open computer on or off. */
    async setAlerts(on: boolean) {
      const { session } = view;
      if (!session) return;
      const computer = find(session.computer.id)!;
      if (on) await askForAlerts(session);
      else {
        await session.call("phoneAlerts", { type: "off" });
        show({ alertMode: undefined });
      }
      show({ computers: await store.save({ ...computer, alerts: on }) });
    },
    pause: () => view.session?.pause(),
    resume: () => view.session?.resume(),
    close: () => view.session?.close(),
    report: (error: unknown) => show({ notice: messageOf(error) }),
  };
}
export type Phone = ReturnType<typeof openPhone>;
