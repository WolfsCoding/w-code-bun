import type { Database } from "bun:sqlite";
import type { SecretStore } from "@w-code/connect/secrets";
import type { Exec } from "./network";
import {
  sshForward,
  sshProblem,
  sshShell,
  sshTarget,
  startThere,
  wslAwake,
  wslDistros,
  wslShell,
  type Held,
  type Hold,
  type Runtime,
} from "./reach";
import { portForwards } from "./ports";
import { cleanName } from "./store";
import type { LocalServer } from "@w-code/browser/types";
import type { HostDescriptor, Machine, MachineAction, MachineReply, PairReply } from "./types";
import { readRelayLink, relayForward } from "./viaRelay";

type Row = Omit<Machine, "connected">;
export type MachineDeps = {
  /** This host, which the other one lists as a device. */
  own: { id: string; label: () => string };
  run: Exec;
  hold: Hold;
  /** Where the session with a machine is kept. Never in the database. */
  secrets: (id: string) => SecretStore;
  runtime: () => Promise<Runtime>;
  /** Shows a machine in a window of its own. Without it the page opens the address itself. */
  open?: (url: string, title: string) => void;
};
type Way = { address: string; held?: Held };

function freePort() {
  const socket = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = socket;
  socket.stop(true);
  return port;
}
async function describe(address: string): Promise<HostDescriptor> {
  const response = await fetch(address + "/.well-known/w-code-bun", {
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  const { id, label, key, protocol } = (await response.json()) as Partial<HostDescriptor>;
  if (protocol !== 1 || typeof id !== "string" || !/^[\w-]{1,64}$/.test(id) || typeof key !== "string")
    throw Error("That address does not answer as W Code.");
  return { id, label: cleanName(label, "W Code"), key, protocol };
}
const unreachable = () => Error("Could not reach that machine. Check that W Code runs there.");

/** The other machines this host's owner uses, and the ways to them that are open now. */
export function machineStore(db: Database, deps: MachineDeps) {
  const { own, run, hold } = deps;
  db.exec(`CREATE TABLE IF NOT EXISTS remoteMachines(
    id TEXT PRIMARY KEY, label TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL)`);
  const rows = db.query<Row, []>("SELECT id,label,kind,target FROM remoteMachines ORDER BY rowid");
  const save = db.query("INSERT OR REPLACE INTO remoteMachines VALUES(?,?,?,?)");
  const drop = db.query("DELETE FROM remoteMachines WHERE id=?");
  const ways = new Map<string, Way>();
  const opening = new Map<string, Promise<{ id: string; address: string }>>();
  let closed = false;

  function find(id: string) {
    const row = rows.all().find((row) => row.id === id);
    if (!row) throw Error("This machine is not in the list any more.");
    return row;
  }
  function disconnect(id: string) {
    ways.get(id)?.held?.stop();
    ways.delete(id);
  }
  /** Swaps a code for a session, which the other host lists under this computer's name. */
  async function pair(
    address: string,
    code: string,
    host: HostDescriptor,
    kind: Machine["kind"],
    target: string,
  ) {
    if (host.id === own.id) throw Error("That is this computer.");
    const response = await fetch(address + "/pair", {
      method: "POST",
      redirect: "error",
      body: JSON.stringify({ code, name: own.label(), kind: "machine" }),
    });
    if (!response.ok) throw Error((await response.text()) || "That machine refused the code.");
    const { token } = (await response.json()) as PairReply;
    await deps.secrets(host.id).set(token);
    save.run(host.id, host.label, kind, target);
  }
  /** Whether the machine still takes the saved session. */
  async function accepted(address: string, id: string) {
    const token = await deps.secrets(id).get();
    if (!token) return false;
    const response = await fetch(address + "/session", {
      method: "POST",
      redirect: "error",
      headers: { authorization: "Bearer " + token },
    });
    return response.ok;
  }

  async function connectDirect({ id, target }: Row) {
    const host = await describe(target).catch(() => {
      throw unreachable();
    });
    // The session only goes to the machine it is from.
    if (host.id !== id)
      throw Error("Another W Code answers at this address now. Remove it and pair again.");
    if (!(await accepted(target, id)))
      throw Error("That machine ended this computer's access. Pair again with a new code.");
    return { id, address: target };
  }
  /** Through a relay. With a code it pairs, and without one it uses the saved session. */
  async function connectRelayed(target: string, id?: string, code?: string) {
    const [relay, key] = target.split("#");
    const held = await relayForward(relay, key);
    const address = "http://127.0.0.1:" + held.port;
    try {
      const host = await describe(address).catch(() => {
        throw Error("Could not reach that machine through the relay. Check that W Code runs there.");
      });
      if (id && host.id !== id) throw Error("Another W Code answers there now. Pair again.");
      if (code) await pair(address, code, host, "relay", target);
      else if (!(await accepted(address, host.id)))
        throw Error("That machine ended this computer's access. Pair again with a new code.");
      if (closed) throw Error("W Code is closing.");
      disconnect(host.id);
      ways.set(host.id, { address, held });
      return { id: host.id, address };
    } catch (error) {
      held.stop();
      throw error;
    }
  }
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
  async function connectThrough(kind: "ssh" | "wsl", target: string) {
    const { shell, problem } = shellOf(kind, target);
    const runtime = await deps.runtime();
    const known = rows.all().find((row) => row.kind === kind && row.target === target);
    const session = known && (await deps.secrets(known.id).get());
    const port = kind === "wsl" ? freePort() : undefined;
    let there = await startThere(shell, runtime, { pair: !session, port, problem });
    if (there.id === own.id) throw Error("That is this computer.");
    const old = ways.get(there.id);
    if (old) disconnect(there.id);
    const local = kind === "ssh" ? freePort() : there.port;
    const address = "http://127.0.0.1:" + local;
    const held = kind === "ssh" ? sshForward(hold, target, local, there.port) : wslAwake(hold, target);
    let ended: string | undefined;
    void held.exited.then((stderr) => {
      ended = stderr;
      if (ways.get(there.id)?.held === held) ways.delete(there.id);
    });
    try {
      let host: HostDescriptor | undefined;
      for (const end = Date.now() + 20_000; !host && ended === undefined && !closed;) {
        host = await describe(address).catch(() => undefined);
        if (host || Date.now() > end) break;
        await Bun.sleep(100);
      }
      if (ended !== undefined) throw Error(problem(ended));
      if (!host) throw unreachable();
      if (host.id !== there.id)
        throw Error(`Another program on this computer uses port ${local}. Close it and try again.`);
      if (!session || !(await accepted(address, host.id))) {
        if (!there.code) there = await startThere(shell, runtime, { pair: true, problem });
        if (!there.code) throw Error("The other machine gave no code.");
        await pair(address, there.code, host, kind, target);
      }
      if (closed) throw Error("W Code is closing.");
      ways.set(host.id, { address, held });
      return { id: host.id, address };
    } catch (error) {
      held.stop();
      throw error;
    }
  }
  function connect(row: Pick<Row, "kind" | "target"> & { id?: string }) {
    const way = row.id && ways.get(row.id);
    if (way) return Promise.resolve({ id: row.id!, address: way.address });
    const key = row.kind + " " + row.target;
    let promise = opening.get(key);
    if (!promise) {
      promise = (
        row.kind === "direct"
          ? connectDirect(find(row.id!))
          : row.kind === "relay"
            ? connectRelayed(row.target, row.id)
            : connectThrough(row.kind, row.target)
      ).finally(() => opening.delete(key));
      opening.set(key, promise);
    }
    return promise;
  }

  /** Calls a method of another machine. It opens the way there first. */
  async function ask(id: string, method: string, args: unknown[]): Promise<unknown> {
    const { address } = await connect(find(id));
    const token = await deps.secrets(id).get();
    const response = await fetch(address + "/api/" + method, {
      method: "POST",
      redirect: "error",
      headers: { authorization: "Bearer " + token },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(300_000),
    }).catch(() => {
      throw Error("The connection to that machine ended. Try again.");
    });
    if (response.ok) return response.json();
    const problem = await response.text();
    throw Error(
      problem === "Unknown method"
        ? "Update W Code on that machine first."
        : problem || "That machine refused.",
    );
  }
  const forwards = portForwards(async (id) => {
    const { address } = await connect(find(id));
    const token = await deps.secrets(id).get();
    if (!token) throw Error("Pair with that machine again.");
    return { address, token };
  });
  const serversOf = (id: string) => ask(id, "devServers", []) as Promise<LocalServer[] | null>;

  return {
    async machines(action: MachineAction): Promise<MachineReply> {
      let url: string | undefined;
      let show: { id: string; address: string } | undefined;
      let servers: LocalServer[] | null | undefined;
      switch (action?.type) {
        case "list":
          break;
        case "add": {
          const relayed = readRelayLink(action.link);
          if (relayed) {
            await connectRelayed(relayed.relay + "#" + relayed.host, undefined, relayed.code);
            break;
          }
          let link: URL;
          try {
            link = new URL(action.link.trim());
          } catch {
            throw Error("Paste the whole pairing link, from http:// to the end of the code.");
          }
          const code = decodeURIComponent(link.hash.slice(1));
          if (!/^https?:$/.test(link.protocol) || link.pathname !== "/pair" || !code)
            throw Error("Paste the whole pairing link, from http:// to the end of the code.");
          const host = await describe(link.origin).catch(() => {
            throw unreachable();
          });
          await pair(link.origin, code, host, "direct", link.origin);
          break;
        }
        case "ssh":
          sshTarget(action.target);
          show = await connect({ kind: "ssh", target: action.target.trim() });
          break;
        case "wsl":
          if (!(await wslDistros(run)).includes(action.distro)) throw Error("No such WSL distribution.");
          show = await connect({ kind: "wsl", target: action.distro });
          break;
        case "open":
          show = await connect(find(action.id));
          break;
        case "disconnect":
          forwards.end(action.id);
          disconnect(action.id);
          break;
        case "servers":
          servers = await serversOf(action.id);
          break;
        case "shareServers": {
          const { kind, target } = find(action.id);
          if (kind !== "ssh" && kind !== "wsl") throw Error("Turn this on at that machine.");
          const { shell, problem } = shellOf(kind, target);
          await startThere(shell, await deps.runtime(), { pair: false, devServers: true, problem });
          servers = await serversOf(action.id);
          break;
        }
        case "forward":
          find(action.id);
          if (!(await serversOf(action.id))) throw Error("That machine does not share its dev servers.");
          await forwards.start(action.id, action.port);
          break;
        case "stopForward":
          forwards.stop(action.id, action.port);
          break;
        case "forget": {
          const row = find(action.id);
          const secret = deps.secrets(row.id);
          const token = await secret.get();
          // Best effort: a machine that is off keeps this computer in its list until it expires.
          const address =
            row.kind === "direct"
              ? row.target
              : row.kind === "relay"
                ? await connect(row).then(
                    (way) => way.address,
                    () => undefined,
                  )
                : ways.get(row.id)?.address;
          if (address && token)
            await fetch(address + "/sign-out", {
              method: "POST",
              headers: { authorization: "Bearer " + token },
              signal: AbortSignal.timeout(5000),
            }).catch(() => {});
          forwards.end(row.id);
          await secret.delete();
          drop.run(row.id);
          disconnect(row.id);
          break;
        }
        default:
          throw Error("Unknown request");
      }
      if (show) {
        const token = await deps.secrets(show.id).get();
        url = show.address + "/#" + token;
        if (deps.open) {
          deps.open(url, find(show.id).label + " · W Code Bun");
          url = undefined;
        }
      }
      return {
        machines: rows.all().map((row) => ({ ...row, connected: ways.has(row.id) })),
        distros: await wslDistros(run),
        forwards: forwards.list(),
        ...(servers !== undefined ? { servers } : {}),
        ...(url ? { url } : {}),
      };
    },
    label: (id: string) => find(id).label,
    ask,
    close() {
      closed = true;
      forwards.end();
      for (const id of [...ways.keys()]) disconnect(id);
    },
  };
}
