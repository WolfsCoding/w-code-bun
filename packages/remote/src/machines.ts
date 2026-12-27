import { Context, Effect, Exit, Fiber, FiberSet, Layer, Scope } from "effect";
import { homedir } from "node:os";
import { join } from "node:path";
import { environments, sameRoute, sshAliases } from "./environments";
import type { Database } from "bun:sqlite";
import type { SecretStore } from "@w-code/connect/secrets";
import type { Exec } from "./network";
import {
  sshForward,
  sshProblem,
  sshShell,
  sshTarget,
  startThereEffect,
  wslAwake,
  wslDistros,
  wslShell,
  type Held,
  type Hold,
  type Runtime,
} from "./reach";
import { PortForwards } from "./ports";
import { attempt, cleanName, RemoteError, waitFor, type Refused } from "./store";
import type { LocalServer } from "@w-code/browser/types";
import type {
  HostDescriptor,
  Machine,
  MachineAction,
  MachineReply,
  PairReply,
  Route,
  ClientScope,
} from "./types";
import { readRelayLink, relayForwardEffect } from "./viaRelay";

type Row = Omit<Machine, "connected">;
export type MachineDeps = {
  /** This host, which the other one lists as a device. */
  own: { id: string; label: () => string };
  run: Exec;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  hold: Hold;
  /** Where the session with a machine is kept. Never in the database. */
  secrets: (id: string) => SecretStore;
  runtime: () => Promise<Runtime>;
  /** Shows a machine in a window of its own. Without it the page opens the address itself. */
  open?: (url: string, title: string) => void;
};
type Way = { address: string; route: Route; held?: Held };
type Opening = { route: Route; expected?: string; id?: string; cancelled: boolean };
type Connection = { id: string; address: string };

function freePort() {
  const socket = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = socket;
  socket.stop(true);
  return port;
}
const problemOf = (message: string) => new RemoteError({ message });
const unreachable = () => problemOf("Could not reach that machine. Check that W Code runs there.");

/** The other machines this host's owner uses, and the ways to them that are open now. */
const makeMachines = Effect.fn("MachineDirectory.make")(function* (db: Database, deps: MachineDeps) {
  const { own, run, hold, request = fetch } = deps;
  const lifetime = yield* Effect.scope;

  // The caller's request scope covers both fetch and the later JSON or text read.
  const send = (address: string, init: RequestInit, timeout?: number) =>
    Effect.flatMap(Effect.abortSignal, (signal) =>
      waitFor(() =>
        request(address, {
          ...init,
          signal: timeout ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : signal,
        }),
      ),
    );
  const describe = Effect.fn("MachineDirectory.describe")(function* (address: string) {
    const response = yield* send(address + "/.well-known/w-code-bun", { redirect: "error" }, 8000);
    const { id, label, key, protocol } = (yield* waitFor(() =>
      response.json(),
    )) as Partial<HostDescriptor>;
    if (protocol !== 1 || typeof id !== "string" || !/^[\w-]{1,64}$/.test(id) || typeof key !== "string")
      return yield* Effect.fail(problemOf("That address does not answer as W Code."));
    return { id, label: cleanName(label, "W Code"), key, protocol } satisfies HostDescriptor;
  }, Effect.scoped);
  db.exec(`CREATE TABLE IF NOT EXISTS remoteMachines(
    id TEXT PRIMARY KEY, label TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL)`);
  const rows = db.query<Row, []>("SELECT id,label,kind,target FROM remoteMachines ORDER BY rowid");
  const save = db.query("INSERT OR REPLACE INTO remoteMachines VALUES(?,?,?,?)");
  const drop = db.query("DELETE FROM remoteMachines WHERE id=?");
  const settings = environments(db);
  const direct = new Map<string, Route>();
  const permissions = new Map<string, ClientScope[] | undefined>();
  const problems = new Map<string, string>();
  const checking = new Set<string>();
  const listed = () =>
    rows
      .all()
      .map((row) => {
        const prefs = settings.get(row.id);
        return {
          ...row,
          ...prefs,
          label: prefs.alias ?? row.label,
          routes: settings.getRoutes(row),
          scopes: permissions.get(row.id),
          problem: problems.get(row.id),
          checking: checking.has(row.id),
          activeRoute: ways.get(row.id)?.route ?? direct.get(row.id),
          connected: ways.has(row.id) || direct.has(row.id),
        };
      })
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  const ways = new Map<string, Way>();
  const opening = new Map<
    string,
    { requestedId?: string; attempt: Opening; fiber: Fiber.Fiber<Connection, RemoteError | Refused> }
  >();
  const forgetting = new Set<string>();
  let closed = false;

  function find(id: string) {
    const row = rows.all().find((row) => row.id === id);
    if (!row) throw Error("This machine is not in the list any more.");
    return row;
  }
  function disconnect(id: string) {
    const way = ways.get(id);
    ways.delete(id);
    direct.delete(id);
    way?.held?.stop();
  }
  const cancelOpening = Effect.fn("MachineDirectory.cancelOpening")(function* (id: string) {
    const pending = [];
    for (const { requestedId, attempt, fiber } of opening.values()) {
      if (requestedId !== id && attempt.id !== id) continue;
      attempt.cancelled = true;
      pending.push(fiber);
    }
    yield* Fiber.interruptAll(pending);
    return pending.length > 0;
  });
  // Ownership passes to ways only after setup succeeds. An interrupted or superseded
  // attempt must release its own forward, never the one that replaced it.
  const finish = (attempt: Opening, held: Held, exit: Exit.Exit<Connection, unknown>) =>
    Effect.sync(() => {
      if (Exit.isFailure(exit) || closed || attempt.cancelled) return held.stop();
      const { id, address } = exit.value;
      disconnect(id);
      ways.set(id, { address, held, route: attempt.route });
    });
  /** Swaps a code for a session, which the other host lists under this computer's name. */
  const pair = Effect.fn("MachineDirectory.pair")(function* (
    address: string,
    code: string,
    host: HostDescriptor,
    kind: Machine["kind"],
    target: string,
  ) {
    if (host.id === own.id) return yield* Effect.fail(problemOf("That is this computer."));
    const response = yield* send(address + "/pair", {
      method: "POST",
      redirect: "error",
      body: JSON.stringify({ code, name: own.label(), kind: "machine" }),
    });
    if (!response.ok)
      return yield* Effect.fail(
        problemOf((yield* waitFor(() => response.text())) || "That machine refused the code."),
      );
    const { token, device } = (yield* waitFor(() => response.json())) as PairReply;
    if (typeof token !== "string" || !token)
      return yield* Effect.fail(problemOf("Missing pairing session."));
    const previous = rows.all().find((row) => row.id === host.id);
    // Retire the superseded session through a previously saved address only.
    const oldToken = previous && (yield* waitFor(() => deps.secrets(host.id).get()));
    permissions.set(host.id, device?.scopes);
    problems.delete(host.id);
    // Forget waits for this local commit before deleting the credential and row.
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* waitFor(() => deps.secrets(host.id).set(token));
        yield* attempt(
          db.transaction(() => {
            const existing = rows.all().find((row) => row.id === host.id);
            const routes = existing ? settings.getRoutes(existing) : [];
            save.run(host.id, host.label, kind, target);
            if (!routes.some((route) => sameRoute(route, { kind, target })))
              routes.push({ kind, target });
            settings.setRoutes(host.id, routes);
            settings.save(host.id, { disabled: false });
          }),
        );
      }),
    );
    if (previous && oldToken && oldToken !== token) {
      const verified = previous.kind === "direct" ? previous.target : ways.get(host.id)?.address;
      if (verified)
        yield* Effect.gen(function* () {
          if ((yield* describe(verified)).id !== host.id) return;
          yield* send(
            verified + "/sign-out",
            { method: "POST", redirect: "error", headers: { authorization: "Bearer " + oldToken } },
            5000,
          );
        }).pipe(Effect.ignore);
    }
  }, Effect.scoped);
  /** Whether the machine still takes the saved session. */
  const accepted = Effect.fn("MachineDirectory.accepted")(function* (address: string, id: string) {
    const token = yield* waitFor(() => deps.secrets(id).get());
    if (!token) return false;
    const response = yield* send(address + "/session", {
      method: "POST",
      redirect: "error",
      headers: { authorization: "Bearer " + token },
    });
    if (!response.ok) return false;
    const { device } = yield* waitFor(() => response.json() as Promise<Omit<PairReply, "token">>);
    permissions.set(id, device?.scopes);
    return true;
  }, Effect.scoped);

  const connectDirect = Effect.fn("MachineDirectory.direct")(function* (
    target: string,
    pending: Opening,
    code?: string,
  ) {
    const host = yield* describe(target).pipe(Effect.mapError(unreachable));
    if (code && pending.expected && host.id !== pending.expected)
      return yield* Effect.fail(problemOf("This address belongs to a different environment."));
    if (code) {
      pending.id = host.id;
      yield* pair(target, code, host, "direct", target);
      return { id: host.id, address: target };
    }
    // The session only goes to the machine it is from.
    if (host.id !== pending.id)
      return yield* Effect.fail(
        problemOf("Another W Code answers at this address now. Remove it and pair again."),
      );
    if (!(yield* accepted(target, host.id)))
      return yield* Effect.fail(
        problemOf("That machine ended this computer's access. Pair again with a new code."),
      );
    return { id: host.id, address: target };
  });
  /** Through a relay. With a code it pairs, and without one it uses the saved session. */
  const connectRelayed = Effect.fn("MachineDirectory.relay")(function* (
    target: string,
    pending: Opening,
    code?: string,
  ) {
    const [relay, key] = target.split("#");
    return yield* Effect.acquireUseRelease(
      relayForwardEffect(relay, key),
      (held) =>
        Effect.gen(function* () {
          const address = "http://127.0.0.1:" + held.port;
          const host = yield* describe(address).pipe(
            Effect.mapError(() =>
              problemOf("Could not reach that machine through the relay. Check that W Code runs there."),
            ),
          );
          if (
            (pending.expected && host.id !== pending.expected) ||
            (!code && pending.id && host.id !== pending.id)
          )
            return yield* Effect.fail(problemOf("Another W Code answers there now. Pair again."));
          pending.id = host.id;
          if (code) yield* pair(address, code, host, "relay", target);
          else if (!(yield* accepted(address, host.id)))
            return yield* Effect.fail(
              problemOf("That machine ended this computer's access. Pair again with a new code."),
            );
          if (closed) return yield* Effect.fail(problemOf("W Code is closing."));
          return { id: host.id, address };
        }),
      (held, exit) => finish(pending, held, exit),
    );
  });
  function shellOf(kind: "ssh" | "wsl", target: string) {
    return {
      shell: kind === "ssh" ? sshShell(run, target) : wslShell(run, target),
      problem: (stderr: string) =>
        kind === "ssh"
          ? sshProblem(target, stderr)
          : `Could not start ${target}. ${stderr.trim()}`.trim(),
    };
  }
  /** SSH and WSL: starts the host over there and opens a way to its gateway. */
  const connectThrough = Effect.fn("MachineDirectory.forward")(function* (
    kind: "ssh" | "wsl",
    target: string,
    pending: Opening,
  ) {
    const { shell, problem } = shellOf(kind, target);
    const runtime = yield* waitFor(deps.runtime);
    const known = rows
      .all()
      .find((row) => settings.getRoutes(row).some((route) => sameRoute(route, { kind, target })));
    const session = known && (yield* waitFor(() => deps.secrets(known.id).get()));
    const port = kind === "wsl" ? freePort() : undefined;
    let there = yield* startThereEffect(shell, runtime, { pair: !session, port, problem });
    if (there.id === own.id) return yield* Effect.fail(problemOf("That is this computer."));
    if (pending.expected && there.id !== pending.expected)
      return yield* Effect.fail(problemOf("This host belongs to a different environment."));
    pending.id = there.id;
    const old = ways.get(there.id);
    if (old) disconnect(there.id);
    const local = kind === "ssh" ? freePort() : there.port;
    const address = "http://127.0.0.1:" + local;
    return yield* Effect.acquireUseRelease(
      attempt(() =>
        kind === "ssh" ? sshForward(hold, target, local, there.port) : wslAwake(hold, target),
      ),
      (held) =>
        Effect.gen(function* () {
          let ended: string | undefined;
          void held.exited.then((stderr) => {
            ended = stderr;
            if (ways.get(there.id)?.held === held) ways.delete(there.id);
          });
          let host: HostDescriptor | undefined;
          for (const end = Date.now() + 20_000; !host && ended === undefined && !closed;) {
            host = yield* describe(address).pipe(Effect.catch(() => Effect.succeed(undefined)));
            if (host || Date.now() > end) break;
            yield* Effect.sleep(100);
          }
          if (ended !== undefined) return yield* Effect.fail(problemOf(problem(ended)));
          if (!host) return yield* Effect.fail(unreachable());
          if (host.id !== there.id)
            return yield* Effect.fail(
              problemOf(`Another program on this computer uses port ${local}. Close it and try again.`),
            );
          if (!session || !(yield* accepted(address, host.id))) {
            if (!there.code) there = yield* startThereEffect(shell, runtime, { pair: true, problem });
            if (!there.code) return yield* Effect.fail(problemOf("The other machine gave no code."));
            yield* pair(address, there.code, host, kind, target);
          }
          if (closed) return yield* Effect.fail(problemOf("W Code is closing."));
          if (ended !== undefined) return yield* Effect.fail(problemOf(problem(ended)));
          return { id: host.id, address };
        }),
      (held, exit) => finish(pending, held, exit),
    );
  });
  const connect = Effect.fn("MachineDirectory.connect")(function* (
    row: Pick<Row, "kind" | "target"> & { id?: string },
    options: { code?: string; expected?: string; signOut?: boolean } = {},
  ) {
    if (closed) return yield* Effect.fail(problemOf("W Code is closing."));
    const id =
      row.id ??
      options.expected ??
      rows.all().find((it) => settings.getRoutes(it).some((route) => sameRoute(route, row)))?.id;
    if (id && forgetting.has(id) && !options.signOut)
      return yield* Effect.fail(problemOf("This machine is being removed."));
    const way = row.id && ways.get(row.id);
    if (way) return { id: row.id!, address: way.address };
    // Pairing spends a code and cannot share an ordinary reconnect.
    const key =
      options.code || options.expected
        ? crypto.randomUUID()
        : JSON.stringify([id, row.kind, row.target]);
    const pending = opening.get(key);
    if (pending) return yield* Fiber.join(pending.fiber);
    const current: Opening = {
      id,
      route: { kind: row.kind, target: row.target },
      expected: options.expected ?? row.id,
      cancelled: false,
    };
    const open =
      row.kind === "direct"
        ? connectDirect(row.target, current, options.code)
        : row.kind === "relay"
          ? connectRelayed(row.target, current, options.code)
          : connectThrough(row.kind, row.target, current);
    const fiber = yield* Effect.forkIn(
      open.pipe(
        Effect.tap(({ id }) =>
          Effect.sync(() => {
            if (row.kind === "direct" && !current.cancelled) direct.set(id, current.route);
          }),
        ),
      ),
      lifetime,
    );
    opening.set(key, { requestedId: id, attempt: current, fiber });
    fiber.addObserver(() => {
      if (opening.get(key)?.fiber === fiber) opening.delete(key);
    });
    return yield* Fiber.join(fiber);
  });

  const reconnect = Effect.fn("MachineDirectory.reconnect")(function* (id: string) {
    const row = yield* attempt(() => find(id));
    if (settings.get(id).disabled)
      return yield* Effect.fail(problemOf("Enable this environment first."));
    let failure: RemoteError | Refused = unreachable();
    for (const route of settings.getRoutes(row)) {
      const result = yield* Effect.result(connect({ ...route, id }));
      if (result._tag === "Success") {
        problems.delete(id);
        return result.success;
      }
      failure = result.failure;
    }
    direct.delete(id);
    problems.set(id, failure.message);
    return yield* Effect.fail(failure);
  });
  // Probe saved environments without blocking desktop launch. A disconnected tunnel stays
  // closed until the user asks for it. Direct addresses have no process to signal a failure.
  if (deps.open)
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        let first = true;
        while (!closed) {
          const ids = listed().filter(
            (m) => !m.disabled && (first || direct.has(m.id) || problems.has(m.id)),
          );
          yield* Effect.forEach(
            ids,
            (m) =>
              Effect.gen(function* () {
                if (closed || forgetting.has(m.id) || !rows.all().some((row) => row.id === m.id)) return;
                checking.add(m.id);
                yield* reconnect(m.id).pipe(
                  Effect.ignore,
                  Effect.ensuring(Effect.sync(() => checking.delete(m.id))),
                );
              }),
            { concurrency: 4 },
          );
          first = false;
          yield* Effect.sleep("30 seconds");
        }
      }),
    );
  const wayTo = Effect.fn("MachineDirectory.wayTo")(function* (id: string) {
    const { address } = yield* reconnect(id);
    const token = yield* waitFor(() => deps.secrets(id).get());
    if (!token) return yield* Effect.fail(problemOf("Pair with that machine again."));
    return { address, token };
  });
  const ask = Effect.fn("MachineDirectory.ask")(function* (id: string, method: string, args: unknown[]) {
    const { address, token } = yield* wayTo(id);
    const response = yield* send(
      address + "/api/" + method,
      {
        method: "POST",
        redirect: "error",
        headers: { authorization: "Bearer " + token },
        body: JSON.stringify(args),
      },
      method === "sharing" ? 10_000 : 300_000,
    ).pipe(Effect.mapError(() => problemOf("The connection to that machine ended. Try again.")));
    if (response.ok) return yield* waitFor(() => response.json() as Promise<unknown>);
    const problem = yield* waitFor(() => response.text());
    return yield* Effect.fail(
      problemOf(
        problem === "Unknown method"
          ? "Update W Code on that machine first."
          : problem || "That machine refused.",
      ),
    );
  }, Effect.scoped);
  const forwards = Context.get(yield* Layer.build(PortForwards.layer(wayTo)), PortForwards);
  const serversOf = (id: string) =>
    ask(id, "devServers", []).pipe(Effect.map((value) => value as LocalServer[] | null));
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      closed = true;
      yield* forwards.end();
      for (const id of [...ways.keys()]) disconnect(id);
    }),
  );

  return {
    listed,
    preferences: settings.get,
    machines: Effect.fn("MachineDirectory.request")(function* (action: MachineAction) {
      let url: string | undefined;
      let hosts: string[] | undefined;
      let show: { id: string; address: string } | undefined;
      let servers: LocalServer[] | null | undefined;
      switch (action?.type) {
        case "list":
          break;
        case "hosts":
          hosts = sshAliases(
            yield* waitFor(() =>
              Bun.file(join(homedir(), ".ssh", "config"))
                .text()
                .catch(() => ""),
            ),
          );
          break;
        case "balance":
          yield* attempt(() => settings.save("", { balance: action.enabled }));
          break;
        case "settings": {
          const { id, patch } = action;
          if (id) yield* attempt(() => find(id));
          yield* attempt(() => settings.save(id, patch));
          if (patch.disabled) {
            problems.delete(id);
            yield* cancelOpening(id);
            yield* forwards.end(id);
            disconnect(id);
          }
          break;
        }
        case "check":
          if (ways.has(action.id)) {
            yield* forwards.end(action.id);
            disconnect(action.id);
          }
          yield* reconnect(action.id);
          break;
        case "route": {
          const { id, to, route } = action;
          const row = yield* attempt(() => find(id));
          const routes = settings.getRoutes(row);
          const from = routes.findIndex((item) => sameRoute(item, route));
          if (from < 0 || (to !== null && (!Number.isInteger(to) || to < 0 || to >= routes.length)))
            return yield* Effect.fail(problemOf("The routes changed. Try again."));
          const [moved] = routes.splice(from, 1);
          if (to !== null) routes.splice(to, 0, moved);
          yield* attempt(() => settings.setRoutes(id, routes));
          if (to === null && sameRoute(ways.get(id)?.route ?? direct.get(id) ?? row, route)) {
            yield* forwards.end(id);
            disconnect(id);
          }
          break;
        }
        case "add": {
          if (action.expected) yield* attempt(() => find(action.expected!));
          const relayed = yield* attempt(() => readRelayLink(action.link));
          if (relayed) {
            const paired = yield* connect(
              { kind: "relay", target: relayed.relay + "#" + relayed.host },
              { code: relayed.code, expected: action.expected },
            );
            if (action.access) yield* attempt(() => settings.save(paired.id, { link: action.access }));
            break;
          }
          let link: URL;
          try {
            link = new URL(action.link.trim());
          } catch {
            return yield* Effect.fail(
              problemOf("Paste the whole pairing link, from http:// to the end of the code."),
            );
          }
          const code = decodeURIComponent(link.hash.slice(1));
          if (!/^https?:$/.test(link.protocol) || link.pathname !== "/pair" || !code)
            return yield* Effect.fail(
              problemOf("Paste the whole pairing link, from http:// to the end of the code."),
            );
          const paired = yield* connect(
            { kind: "direct", target: link.origin },
            { code, expected: action.expected },
          );
          if (action.access) yield* attempt(() => settings.save(paired.id, { link: action.access }));
          break;
        }
        case "ssh":
          yield* attempt(() => sshTarget(action.target));
          if (action.expected) yield* attempt(() => find(action.expected!));
          show = yield* connect(
            { kind: "ssh", target: action.target.trim() },
            { expected: action.expected },
          );
          if (action.expected) show = undefined;
          break;
        case "wsl":
          if (!(yield* waitFor(() => wslDistros(run))).includes(action.distro))
            return yield* Effect.fail(problemOf("No such WSL distribution."));
          show = yield* connect({ kind: "wsl", target: action.distro });
          break;
        case "draft":
        case "open":
          show = yield* reconnect(action.id);
          break;
        case "disconnect":
          problems.delete(action.id);
          yield* cancelOpening(action.id);
          yield* forwards.end(action.id);
          disconnect(action.id);
          break;
        case "servers":
          servers = yield* serversOf(action.id);
          break;
        case "shareServers": {
          const { kind, target } = yield* attempt(() => find(action.id));
          if (kind !== "ssh" && kind !== "wsl")
            return yield* Effect.fail(problemOf("Turn this on at that machine."));
          const { shell, problem } = shellOf(kind, target);
          const runtime = yield* waitFor(deps.runtime);
          yield* startThereEffect(shell, runtime, { pair: false, devServers: true, problem });
          servers = yield* serversOf(action.id);
          break;
        }
        case "forward":
          yield* attempt(() => find(action.id));
          if (!(yield* serversOf(action.id)))
            return yield* Effect.fail(problemOf("That machine does not share its dev servers."));
          yield* forwards.start(action.id, action.port);
          break;
        case "stopForward":
          yield* forwards.stop(action.id, action.port);
          break;
        case "forget": {
          const row = yield* attempt(() => find(action.id));
          if (forgetting.has(row.id))
            return yield* Effect.fail(problemOf("This machine is being removed."));
          forgetting.add(row.id);
          yield* Effect.gen(function* () {
            const cancelled = yield* cancelOpening(row.id);
            const secret = deps.secrets(row.id);
            const token = yield* waitFor(() => secret.get());
            // Best effort: a machine that is off keeps this computer in its list until it expires.
            const address =
              row.kind === "direct"
                ? yield* describe(row.target).pipe(
                    Effect.map((host) => (host.id === row.id ? row.target : undefined)),
                    Effect.catch(() => Effect.succeed(undefined)),
                  )
                : row.kind === "relay" && !cancelled
                  ? yield* connect(row, { signOut: true }).pipe(
                      Effect.map((way) => way.address),
                      Effect.catch(() => Effect.succeed(undefined)),
                    )
                  : ways.get(row.id)?.address;
            if (address && token)
              yield* send(
                address + "/sign-out",
                {
                  method: "POST",
                  redirect: "error",
                  headers: { authorization: "Bearer " + token },
                },
                5000,
              ).pipe(Effect.scoped, Effect.ignore);
            yield* forwards.end(row.id);
            yield* waitFor(() => secret.delete());
            drop.run(row.id);
            settings.remove(row.id);
            permissions.delete(row.id);
            problems.delete(row.id);
            disconnect(row.id);
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                forgetting.delete(row.id);
              }),
            ),
          );
          break;
        }
        default:
          return yield* Effect.fail(problemOf("Unknown request"));
      }
      if (show) {
        const token = yield* waitFor(() => deps.secrets(show!.id).get());
        url =
          show.address +
          (action.type === "draft" ? "/?draftProject=" + encodeURIComponent(action.project) : "/") +
          "#" +
          token;
        if (deps.open) {
          deps.open(url, find(show.id).label + " · W Code Bun");
          url = undefined;
        }
      }
      return {
        machines: listed(),
        localId: own.id,
        localLabel: own.label(),
        local: settings.get(""),
        balance: !!settings.get("").balance,
        hosts,
        distros: yield* waitFor(() => wslDistros(run)),
        forwards: forwards.list(),
        ...(servers !== undefined ? { servers } : {}),
        ...(url ? { url } : {}),
      } satisfies MachineReply;
    }),
    label: (id: string) => find(id).label,
    ask,
  };
});

export class MachineDirectory extends Context.Service<
  MachineDirectory,
  Effect.Success<ReturnType<typeof makeMachines>>
>()("@w-code/remote/MachineDirectory") {
  static layer(db: Database, deps: MachineDeps) {
    return Layer.effect(MachineDirectory, makeMachines(db, deps));
  }
}

export function machineStore(db: Database, deps: MachineDeps) {
  const scope = Scope.makeUnsafe();
  const service = Context.get(
    Effect.runSync(Layer.buildWithScope(MachineDirectory.layer(db, deps), scope)),
    MachineDirectory,
  );
  const run = Effect.runSync(FiberSet.makeRuntimePromise().pipe(Scope.provide(scope)));
  return {
    machines: (action: MachineAction): Promise<MachineReply> => run(service.machines(action)),
    label: service.label,
    ask: (id: string, method: string, args: unknown[]) => run(service.ask(id, method, args)),
    close: () => {
      return Effect.runPromise(Scope.close(scope, Exit.void));
    },
  };
}
