import { Context, Effect, Exit, Fiber, FiberSet, Layer, Scope, Semaphore } from "effect";
import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { renderSVG } from "uqr";
import { osSecrets, type SecretStore } from "@w-code/connect/secrets";
import { expoPush, phoneAlerts, type PushSender } from "./alerts";
import { GatewayService, type GatewayDeps } from "./gateway";
import type { HostKind } from "./control";
import { GuestShare } from "./guests";
import { MachineDirectory } from "./machines";
import { outsideAgents } from "./outsideAgents";
import { exec, tailscaleServe, tailscaleStatus, type Exec } from "./network";
import { hold, runtimeOf, type Hold, type Runtime } from "./reach";
import { attempt, PairedDevices, RemoteError, waitFor } from "./store";
import type {
  AccessAction,
  AccessReply,
  AccessSnapshot,
  GuestAction,
  GuestReply,
  OutsideAction,
  OutsideReply,
  MachineAction,
  MachineReply,
  PairingCode,
  RelayState,
  TailscaleStatus,
} from "./types";
import { HostRelay, relayUrl } from "./viaRelay";

export type RemoteOptions = {
  /** The folder that gets host.json, for the `w-code` command. */
  profile: string;
  /** What runs this host. The desktop app unless told. */
  kind?: HostKind;
  /** Runs `tailscale`, `ssh` and `wsl`. Tests pass their own. */
  exec?: Exec;
  /** Keeps an SSH forward or WSL open. */
  hold?: Hold;
  machineSecrets?: (id: string) => SecretStore;
  /** Shows another machine's workbench in a window of its own. */
  openMachine?: (url: string, title: string) => void;
  now?: () => number;
  /** Brings the window of the app to the front. */
  show?: () => void;
  /** Ends the process, for a host that is one. */
  stop?: () => void;
  bind?: GatewayDeps["bind"];
  loopback?: GatewayDeps["loopback"];
  /** Sends alerts to phones. Expo's service unless told. */
  push?: PushSender;
};
type Deps = Pick<GatewayDeps, "asset" | "call" | "left" | "ownPorts" | "upgrade" | "websocket"> & {
  assets: string;
  guests: Pick<Parameters<typeof GuestShare.layer>[1], "thread" | "title" | "changed">;
  outside: Pick<Parameters<typeof outsideAgents>[1], "serve" | "allows" | "blocked">;
};

function checkedPort(port: number) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error("Pick a port from 1024 to 65535.");
  return port;
}

/** Why a guest cannot come in through this relay. */
function guestProblem({ url, state, guests }: RelayState) {
  if (state !== "online") return "The relay is not connected. Try again once it is.";
  if (!guests) return "Update W Code on the relay first. It does not have the page for guests yet.";
  // Anyone on the way could change a page that comes without encryption.
  const { protocol, hostname } = new URL(url);
  if (protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(hostname))
    return "Guests need a relay whose address starts with https.";
}

/** Paired devices and the gateway of one host. */
const makeRemote = Effect.fn("RemoteAccess.make")(function* (
  db: Database,
  options: RemoteOptions,
  deps: Deps,
) {
  const devices = yield* PairedDevices;
  const { store } = devices;
  const guests = yield* GuestShare;
  const hostRelay = yield* HostRelay;
  const lifetime = yield* Effect.scope;
  const changes = yield* Semaphore.make(1);
  const run = options.exec ?? exec;
  let tailscale: TailscaleStatus = { state: "missing" };
  let checked = 0;
  let closed = false;
  const alerts = phoneAlerts(db, {
    host: store.id,
    mode: () => store.settings().alerts ?? "off",
    devices: store.devices,
    send: options.push ?? expoPush(),
  });
  const outside = outsideAgents(db, {
    ...deps.outside,
    store,
    changed: deps.guests.changed,
    now: options.now,
  });
  const gateway = Context.get(
    yield* Layer.build(
      GatewayService.layer(
        {
          ...deps,
          outside: outside.answer,
          tailnetName: () => tailscale.name,
          bind: options.bind,
          loopback: options.loopback,
        },
        guests,
      ),
    ),
    GatewayService,
  );
  const secrets = options.machineSecrets ?? ((id) => osSecrets(options.profile, "machine-" + id));
  let runtime: Promise<Runtime> | undefined;
  const machines = Context.get(
    yield* Layer.build(
      MachineDirectory.layer(db, {
        own: { id: store.id, label: () => store.label },
        run,
        hold: options.hold ?? hold,
        secrets,
        runtime: () => (runtime ??= runtimeOf(deps.assets).finally(() => (runtime = undefined))),
        open: options.openMachine,
      }),
    ),
    MachineDirectory,
  );

  // Finalizers run in reverse order. Stop outside clients before relays, forwards and listeners.
  const relays = yield* Scope.fork(lifetime);
  yield* Effect.addFinalizer(() => Effect.sync(outside.close));

  const checkTailscale = Effect.gen(function* () {
    if (checked && Date.now() - checked < 30_000) return;
    tailscale = yield* waitFor((signal) => tailscaleStatus(run, signal));
    checked = Date.now();
  });
  const joinAt = Effect.fn("RemoteAccess.join")(function* (relay: { url: string; key: string }) {
    const scope = yield* Scope.fork(relays);
    const connection = yield* hostRelay
      .join(relay, { publicKey: store.publicKey, privateKey: store.privateKey }, gateway.ensure)
      .pipe(Scope.provide(scope));
    return { connection, close: Scope.close(scope, Exit.void) };
  });
  let relayed: Effect.Success<ReturnType<typeof joinAt>> | undefined;
  const needed = () => !!store.settings().tailscaleServe || !!store.settings().relay || outside.isOn();
  const startup = yield* Effect.forkScoped(
    Effect.gen(function* () {
      const { network, relay } = store.settings();
      if (network === "off" && !needed()) return;
      if (relay) relayed = yield* joinAt(relay);
      yield* checkTailscale;
      if (!closed) yield* gateway.set(network, needed());
    }).pipe(
      Effect.catch((error) => Effect.sync(() => console.error("Could not start remote access.", error))),
    ),
    { startImmediately: true },
  );
  const started = Fiber.join(startup);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true;
    }),
  );

  function snapshot(): AccessSnapshot {
    const { network, tailscaleServe = false } = store.settings();
    return {
      label: store.label,
      network,
      port: gateway.port,
      endpoints: gateway.endpoints(tailscale.name, tailscaleServe),
      tailscale,
      tailscaleServe,
      ...(relayed && { relay: relayed.connection.state }),
      alerts: store.settings().alerts ?? "off",
      devServers: !!store.settings().devServers,
      devices: store.devices().map((device) => ({ ...device, online: gateway.online(device.id) })),
      problem: gateway.problem,
    };
  }
  function pairingCode({ code, expires }: Pick<PairingCode, "code" | "expires">): PairingCode {
    const { endpoints, relay } = snapshot();
    const links: { url: string; kind: PairingCode["links"][number]["kind"] }[] = endpoints.map(
      ({ url, kind }) => ({ url: url + "/pair#" + code, kind }),
    );
    if (relay?.state === "online")
      links.push({ url: `${relay.url}/pair#${code}.${store.publicKey}`, kind: "relay" });
    return {
      code,
      expires,
      links: links.map((link) => ({ ...link, qr: renderSVG(link.url, { border: 2 }) })),
    };
  }
  const access = Effect.fn("RemoteAccess.access")(function* (action: AccessAction) {
    if (closed || !action || typeof action !== "object")
      return yield* Effect.fail(new RemoteError({ message: "Unknown request" }));
    yield* started;
    let code: PairingCode | undefined;
    switch (action.type) {
      case "snapshot":
        break;
      case "network":
        if (!["off", "tailnet", "lan"].includes(action.mode))
          return yield* Effect.fail(new RemoteError({ message: "Unknown network access" }));
        if (action.port !== undefined)
          yield* devices.save({ port: yield* attempt(() => checkedPort(action.port!)) });
        checked = 0;
        yield* checkTailscale;
        yield* devices.save({ network: action.mode });
        yield* gateway.set(action.mode, needed());
        break;
      case "tailscaleServe":
        checked = 0;
        yield* checkTailscale;
        if (action.on && tailscale.state !== "ready")
          return yield* Effect.fail(
            new RemoteError({ message: "Install Tailscale on this computer and sign in first." }),
          );
        yield* waitFor((signal) => tailscaleServe(run, gateway.ensure(), action.on === true, signal));
        yield* devices.save({ tailscaleServe: action.on === true });
        if (!action.on && store.settings().network === "off") yield* gateway.set("off", needed());
        break;
      case "relay": {
        const relay = yield* attempt(() => ({
          url: relayUrl(action.url),
          key: String(action.key).trim(),
        }));
        yield* Effect.acquireUseRelease(
          joinAt(relay),
          (next) =>
            Effect.gen(function* () {
              const { state, error } = yield* next.connection.settled;
              if (closed || state !== "online")
                return yield* Effect.fail(
                  new RemoteError({ message: error ?? "Could not join the relay." }),
                );
              yield* attempt(gateway.ensure);
              yield* devices.save({ relay });
              const previous = relayed;
              relayed = next;
              if (previous) yield* previous.close;
            }),
          (next) => (next === relayed ? Effect.void : next.close),
        );
        break;
      }
      case "relayOff":
        if (relayed) yield* relayed.close;
        relayed = undefined;
        yield* devices.save({ relay: undefined });
        if (store.settings().network === "off") yield* gateway.set("off", needed());
        break;
      case "alerts":
        if (!["off", "private", "named"].includes(action.mode))
          return yield* Effect.fail(new RemoteError({ message: "Unknown alerts" }));
        yield* devices.save({ alerts: action.mode });
        break;
      case "devServers":
        if (typeof action.on !== "boolean")
          return yield* Effect.fail(new RemoteError({ message: "Unknown request" }));
        yield* devices.save({ devServers: action.on });
        gateway.reload();
        break;
      case "code":
        yield* checkTailscale;
        yield* attempt(gateway.ensure);
        code = pairingCode(yield* devices.code);
        break;
      case "revoke":
        yield* devices.revoke(String(action.id));
        gateway.disconnect(String(action.id));
        break;
      case "revokeAll":
        for (const { id } of store.devices()) {
          yield* devices.revoke(id);
          gateway.disconnect(id);
        }
        break;
      default:
        return yield* Effect.fail(new RemoteError({ message: "Unknown request" }));
    }
    yield* checkTailscale;
    return yield* attempt((): AccessReply => ({ ...snapshot(), ...(code ? { code } : {}) }));
  }, changes.withPermit);
  return {
    access,
    guests: (action: GuestAction) =>
      started.pipe(
        Effect.andThen(
          attempt((): GuestReply => {
            const { endpoints, relay } = snapshot();
            const relayProblem = relay && guestProblem(relay);
            if (action?.type === "share" && !endpoints.length && (!relay || relayProblem))
              throw Error(
                relayProblem ??
                  "Turn on network access or a relay under W Connect → Sharing & access first.",
              );
            const secret = guests.act(action);
            if (!secret) return { links: guests.links() };
            const urls: NonNullable<GuestReply["urls"]> = endpoints.map(({ url, kind }) => ({
              url: url + "/guest#" + secret,
              kind,
            }));
            if (relay && !relayProblem)
              urls.push({ url: `${relay.url}/guest#${secret}.${store.publicKey}`, kind: "relay" });
            return { links: guests.links(), urls };
          }),
        ),
      ),
    /** Agents on this computer that use W Code from outside. */
    outside: Effect.fn("RemoteAccess.outside")(function* (action: OutsideAction) {
      yield* started;
      yield* attempt(() => outside.act(action));
      if (action.type === "turn" && action.on) yield* attempt(gateway.ensure);
      if (action.type === "turn" && !action.on && store.settings().network === "off" && !needed())
        yield* gateway.set("off", false);
      return {
        ...outside.state(),
        ...(outside.isOn() && { url: `http://127.0.0.1:${gateway.port}/mcp` }),
      } satisfies OutsideReply;
    }, changes.withPermit),
    guestFile: guests.file,
    alerts,
    /** Whether paired devices may use the built-in browser and reach local ports. */
    get devServers() {
      return !!store.settings().devServers;
    },
    port: () => gateway.port,
    label: () => store.label,
    /** The gateway's loopback port. It starts the gateway when none runs. */
    gatewayPort: (wanted?: number) =>
      started.pipe(
        Effect.andThen(
          attempt(() => {
            // WSL shares its ports with Windows, so the first time Windows says which one is free there.
            if (wanted && !gateway.running && !store.settings().port)
              store.save({ port: checkedPort(wanted) });
            return { port: gateway.ensure(), id: store.id, label: store.label };
          }),
        ),
        changes.withPermit,
      ),
    machines: machines.machines,
    machineLabel: machines.label,
    askMachine: machines.ask,
  };
});

export class RemoteAccess extends Context.Service<
  RemoteAccess,
  Effect.Success<ReturnType<typeof makeRemote>>
>()("@w-code/remote/RemoteAccess") {
  static layer(db: Database, options: RemoteOptions, deps: Deps) {
    return Layer.effect(RemoteAccess, makeRemote(db, options, deps)).pipe(
      Layer.provide(PairedDevices.layer(db, options.now)),
      Layer.provide(
        GuestShare.layer(db, {
          ...deps.guests,
          folder: join(options.profile, "guest-files"),
          now: options.now,
        }),
      ),
    );
  }
}

/** Promise boundary for the synchronous server factory. */
export function createRemote(db: Database, options: RemoteOptions, deps: Deps) {
  const scope = Scope.makeUnsafe();
  const layer = RemoteAccess.layer(db, options, deps).pipe(Layer.provide(HostRelay.live));
  const remote = Context.get(Effect.runSync(Layer.buildWithScope(layer, scope)), RemoteAccess);
  const run = Effect.runSync(FiberSet.makeRuntimePromise().pipe(Scope.provide(scope)));
  return {
    ...remote,
    get devServers() {
      return remote.devServers;
    },
    machines: (action: MachineAction): Promise<MachineReply> => run(remote.machines(action)),
    askMachine: (id: string, method: string, args: unknown[]) =>
      run(remote.askMachine(id, method, args)),
    access: (action: AccessAction) => run(remote.access(action)),
    guests: (action: GuestAction) => run(remote.guests(action)),
    outside: (action: OutsideAction) => run(remote.outside(action)),
    gatewayPort: (wanted?: number) => run(remote.gatewayPort(wanted)),
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}
export type Remote = ReturnType<typeof createRemote>;
