import type { Database } from "bun:sqlite";
import { describe, readDescriptor, routes, validLabel, type Description } from "./descriptor";
import type { AccountView, ConnectAction, ConnectSnapshot, Machine, Presence } from "./types";
import { accountView, current, type AccountSource, type RelayReader } from "./account";

type Window = { id: string; label: string; visible: boolean; activity: () => number };
type Link = {
  source: Window;
  target: Window;
  label: string;
  request: string;
  confirmation: string;
  state: "pending" | "online" | "denied" | "revoked" | "expired";
  expires: number;
};
type Saved = { route: string; description: Description; pinned: boolean; paused: boolean };
type Runtime = Saved & { status: Presence };

// Owned by the desktop process. Only bundled workbenches receive this directory.
// Approval is directional and dies with the window. It grants a live job count only.
export class WindowDirectory {
  readonly windows = new Set<Window>();
  readonly links = new Set<Link>();
  private count = 0;

  join(activity: () => number) {
    const window = {
      id: crypto.randomUUID(),
      label: "Desktop " + ++this.count,
      visible: false,
      activity,
    };
    this.windows.add(window);
    return window;
  }

  withdraw(window: Window) {
    window.visible = false;
    for (const link of this.links) {
      if (link.target === window && (link.state === "online" || link.state === "pending"))
        link.state = "revoked";
    }
  }

  leave(window: Window) {
    this.withdraw(window);
    this.windows.delete(window);
    for (const link of this.links) if (link.source === window) this.links.delete(link);
  }
}

type Options = {
  account?: AccountSource;
  directory?: WindowDirectory;
  activity: () => number;
  ports?: string;
  read?: typeof readDescriptor;
  now?: () => number;
};
const stale = () => Error("This connection changed. Refresh and try again.");
const routeErrors = {
  offline: "Could not reach this runtime. Check that it is running and try again.",
  unsupported: "This address does not serve a compatible W Code or T3 environment.",
  changed: "The environment at this address changed. Remove it before adding it again.",
};

export function createConnect(db: Database, key: string, options: Options) {
  const { directory, activity, read = readDescriptor, now = Date.now } = options;
  const local = directory?.join(activity);
  let account: AccountView = { phase: "signedOut" };
  let viewed: RelayReader | undefined;
  let revision = 0;
  async function refreshAccount() {
    const reader = options.account?.reader();
    if (!reader || !current(reader)) return;
    const request = ++revision;
    const next = await accountView(reader);
    if (request !== revision) return;
    account = next;
    viewed = reader;
  }
  const allow = routes(options.ports);
  db.run(
    "CREATE TABLE IF NOT EXISTS connect_routes (workspace TEXT, route TEXT, data TEXT NOT NULL, PRIMARY KEY(workspace,route))",
  );
  const saved = new Map<string, Runtime>();
  const pins = new Set<string>();
  const paused = new Set<string>();
  for (const { route, data } of db
    .query<{ route: string; data: string }, [string]>(
      "SELECT route,data FROM connect_routes WHERE workspace=?",
    )
    .all(key)) {
    if (!allow.includes(route)) continue;
    try {
      const { description, pinned, paused } = JSON.parse(data) as Saved;
      if (
        !["w", "t3"].includes(description.service) ||
        typeof description.environmentId !== "string" ||
        !validLabel(description.label)
      )
        continue;
      saved.set(route, { route, description, pinned: !!pinned, paused: !!paused, status: "unchecked" });
    } catch {
      /* Ignore unreadable preferences. */
    }
  }
  let closed = false;
  const pending = new Map<Runtime | string, Promise<void>>();
  function write(entry: Runtime) {
    const { route, description, pinned, paused } = entry;
    db.run("INSERT OR REPLACE INTO connect_routes VALUES(?,?,?)", [
      key,
      route,
      JSON.stringify({ description, pinned, paused }),
    ]);
    saved.set(route, entry);
  }
  function check(route: string, adding = false) {
    const existing = saved.get(route);
    if (!allow.includes(route) || Boolean(existing) === adding || existing?.paused) throw stale();
    const requestKey = existing ?? route;
    const active = pending.get(requestKey);
    if (active) return active;
    const task = describe(route, read, existing?.description)
      .then((result) => {
        if (closed || saved.get(route) !== existing || existing?.paused) return;
        if (result.status !== "online") {
          if (existing) existing.status = result.status;
          if (adding) throw Error(routeErrors[result.status]);
          return;
        }
        if (existing && existing.description.label === result.data.label) existing.status = "online";
        else
          write({
            route,
            description: result.data,
            pinned: existing?.pinned ?? false,
            paused: false,
            status: "online",
          });
      })
      .finally(() => pending.delete(requestKey));
    pending.set(requestKey, task);
    return task;
  }
  function links() {
    if (!directory) return [];
    return [...directory.links].filter((link) => {
      if (link.state === "pending" && link.expires <= now()) link.state = "expired";
      return link.source === local || link.target === local;
    });
  }
  function snapshot(): ConnectSnapshot {
    const reader = options.account?.reader();
    if (!current(reader)) {
      account = { phase: "signedOut" };
      viewed = undefined;
    } else if (viewed !== reader) {
      // A new session. Never show the previous account's listings.
      account = { phase: "loading" };
      viewed = reader;
      void refreshAccount();
    }
    const all = links();
    const outgoing = all.filter((link) => link.source === local);
    const machines: Machine[] = outgoing.map(({ target, label, state, confirmation }) => ({
      id: target.id,
      label: state === "online" ? target.label : label,
      kind: "window",
      route: "This desktop session",
      pinned: pins.has(target.id),
      status: state === "online" && paused.has(target.id) ? "paused" : state,
      ...(state === "pending" ? { confirmation } : {}),
      ...(state === "online" && !paused.has(target.id) ? { activity: target.activity() } : {}),
    }));
    for (const { route, description, pinned, paused, status } of saved.values()) {
      machines.push({
        id: route,
        route,
        kind: "runtime",
        label: description.label,
        pinned,
        status: paused ? "paused" : status,
      });
    }
    const signIn = options.account?.signIn?.();
    return {
      account,
      ...(signIn ? { signIn } : {}),
      desktop: !!local,
      label: local?.label ?? "This computer",
      activity: activity(),
      visible: !!local?.visible,
      nearby: [...(directory?.windows ?? [])]
        .filter((w) => w.visible && w !== local && !outgoing.some((l) => l.target === w))
        .map(({ id, label }) => ({ id, label })),
      routes: allow.filter((route) => !saved.has(route)),
      machines: machines.sort((a, b) => Number(b.pinned) - Number(a.pinned)),
      clients: all
        .filter((link) => link.target === local && (link.state === "online" || link.state === "pending"))
        .map((link) => ({
          id: link.request,
          label: link.source.label,
          confirmation: link.confirmation,
          approved: link.state === "online",
        })),
    };
  }
  async function connect(action: ConnectAction): Promise<ConnectSnapshot> {
    if (closed || !action || typeof action !== "object") throw stale();
    const id = "id" in action ? action.id : "";
    const runtime = saved.get(id);
    const all = links();
    const outgoing = all.find((link) => link.source === local && link.target.id === id);
    switch (action.type) {
      case "snapshot":
        break;
      case "refresh":
        await Promise.all([
          refreshAccount(),
          ...[...saved.values()].filter((r) => !r.paused).map((r) => check(r.route)),
        ]);
        break;
      case "signOut":
        if (!options.account?.signOut) throw stale();
        revision++;
        await options.account.signOut();
        break;
      case "add":
        await check(id, true);
        break;
      case "share":
        if (!directory || !local || typeof action.value !== "boolean") throw stale();
        if (action.value) local.visible = true;
        else directory.withdraw(local);
        break;
      case "rename":
        if (!local || !validLabel(action.label))
          throw Error("Enter a name between 1 and 80 characters.");
        if (all.some((l) => l.state === "pending"))
          throw Error("Finish pending requests before renaming this window.");
        local.label = action.label.trim();
        break;
      case "reconnect":
        if (runtime) {
          if (runtime.paused) write({ ...runtime, paused: false, status: "unchecked" });
          await check(id);
          break;
        }
        if (!outgoing) throw stale();
        if (outgoing.state === "online") {
          paused.delete(id);
          break;
        }
      // Expired or revoked links require a fresh approval.
      case "request": {
        const target = [...(directory?.windows ?? [])].find(
          (w) => w.id === id && w !== local && w.visible,
        );
        if (
          !directory ||
          !local ||
          !target ||
          outgoing?.state === "pending" ||
          outgoing?.state === "online"
        )
          throw stale();
        if (outgoing) directory.links.delete(outgoing);
        paused.delete(id);
        directory.links.add({
          source: local,
          target,
          label: target.label,
          state: "pending",
          request: crypto.randomUUID(),
          confirmation: crypto.randomUUID().slice(0, 6).toUpperCase(),
          expires: now() + 120000,
        });
        break;
      }
      case "deny":
      case "approve":
      case "revoke": {
        const link = all.find((l) => l.target === local && l.request === id);
        if (!link || !local?.visible || link.state !== (action.type === "revoke" ? "online" : "pending"))
          throw stale();
        link.state =
          action.type === "approve" ? "online" : action.type === "deny" ? "denied" : "revoked";
        break;
      }
      case "revokeOthers":
        for (const link of all)
          if (link.target === local && link.state === "online") link.state = "revoked";
        break;
      case "pin":
        if (runtime) write({ ...runtime, pinned: !runtime.pinned });
        else if (outgoing) {
          if (!pins.delete(id)) pins.add(id);
        } else throw stale();
        break;
      case "pause":
        if (runtime) write({ ...runtime, paused: true });
        else if (outgoing?.state === "online") paused.add(id);
        else throw stale();
        break;
      case "forget":
        if (runtime) {
          db.run("DELETE FROM connect_routes WHERE workspace=? AND route=?", [key, id]);
          saved.delete(id);
        } else if (directory && outgoing) {
          directory.links.delete(outgoing);
          pins.delete(id);
          paused.delete(id);
        } else throw stale();
        break;
      default:
        throw stale();
    }
    if (closed) throw stale();
    return snapshot();
  }
  return {
    connect,
    close() {
      closed = true;
      if (local) directory?.leave(local);
    },
  };
}
