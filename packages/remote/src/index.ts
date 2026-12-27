import { Context, Effect, Exit, Fiber, FiberSet, Layer, Scope, Semaphore } from "effect";
import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { pairingLinks } from "./pairingLinks";
import { osSecrets, type SecretStore } from "@w-code/connect/secrets";
import { expoPush, phoneAlerts, type PushSender } from "./alerts";
import { GatewayService, type GatewayDeps } from "./gateway";
import type { HostKind } from "./control";
import { GuestShare } from "./guests";
import { MachineDirectory } from "./machines";
import { outsideAgents } from "./outsideAgents";
import { exec, tailscaleServe, tailscaleStatus, type Exec } from "./network";
import { hold, runtimeOf, type Hold, type Runtime } from "./reach";
import { attempt, cleanName, PairedDevices, RemoteError, waitFor } from "./store";
import type {
  AccessAction,
  AccessReply,
  AccessSnapshot,
  Device,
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
import { HostRelay, relayUrl, type Mailbox } from "./viaRelay";
import { newSecret } from "./store";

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
  webhook?: (request: Request, receivedAt?: number) => Promise<Response>;
  guests: Pick<Parameters<typeof GuestShare.layer>[1], "thread" | "title" | "changed" | "enabled">;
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
    const secure =
      relay.url.startsWith("https://") ||
      ["localhost", "127.0.0.1", "[::1]"].includes(new URL(relay.url).hostname);
    const mailbox: Mailbox | undefined =
      secure && deps.webhook
        ? {
            name: store.settings().relay?.url === relay.url ? store.settings().inbox : undefined,
            deliver: deps.webhook,
          }
        : undefined;
    const connection = yield* hostRelay
      .join(relay, { publicKey: store.publicKey, privateKey: store.privateKey }, gateway.ensure, mailbox)
      .pipe(Scope.provide(scope));
    return { connection, mailbox, close: Scope.close(scope, Exit.void) };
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
    const { network, tailscaleServe = false, httpsPort = 443, defaultEndpoint } = store.settings();
    const endpoints = gateway.endpoints(tailscale.name, tailscaleServe);
    for (const endpoint of endpoints) {
      if (endpoint.kind === "https" && httpsPort !== 443) endpoint.url += ":" + httpsPort;
    }
    endpoints.sort((a, b) => Number(b.url === defaultEndpoint) - Number(a.url === defaultEndpoint));
    return {
      httpsPort,
      defaultEndpoint: endpoints[0]?.url,
      pairingLinks: store.pairingLinks(),
      requireApproval: !!store.settings().requireApproval,
      requests: [...store.pending.values()].map(({ device, confirmation, linkId }) => ({
        ...device,
        confirmation,
        linkId,
      })),
      label: store.label,
      network,
      port: gateway.port,
      endpoints,
      tailscale,
      tailscaleServe,
      ...(relayed && { relay: relayed.connection.state, relayPublicKey: store.publicKey }),
      ...(relayed?.mailbox?.configure && { holdWebhooks: !!relayed.mailbox.name }),
      alerts: store.settings().alerts ?? "off",
      devServers: !!store.settings().devServers,
      devices: store.devices().map((device) => ({ ...device, online: gateway.online(device.id) })),
      problem: gateway.problem,
    };
  }
  function pairingCode(link: Omit<PairingCode, "links">): PairingCode {
    return { ...link, links: pairingLinks(link.code, snapshot()) };
  }
  const access = Effect.fn("RemoteAccess.access")(function* (action: AccessAction, caller?: Device) {
    if (closed || !action || typeof action !== "object")
      return yield* Effect.fail(new RemoteError({ message: "Unknown request" }));
    yield* started;
    if (caller) {
      const scopes = caller.scopes;
      const denied = new RemoteError({ message: "This session cannot manage access." });
      if (!store.devices().some((d) => d.id === caller.id)) return yield* Effect.fail(denied);
      if (
        action.type !== "snapshot" &&
        (!scopes?.includes("manageAccess") ||
          ![
            "code",
            "revokeLink",
            "revoke",
            "revokeAll",
            "devServers",
            "alerts",
            "approval",
            "approve",
            "deny",
          ].includes(action.type))
      )
        return yield* Effect.fail(denied);
      if (
        action.type === "code" &&
        (!Array.isArray(action.scopes) || !action.scopes.every((scope) => scopes?.includes(scope)))
      )
        return yield* Effect.fail(denied);
      if (action.type === "revoke" && String(action.id) === caller.id) return yield* Effect.fail(denied);
    }
    let code: PairingCode | undefined;
    switch (action.type) {
      case "snapshot":
        break;
      case "rename": {
        const label = cleanName(action.label, "");
        if (!label) return yield* Effect.fail(new RemoteError({ message: "Enter a machine name." }));
        yield* devices.save({ label });
        break;
      }
      case "defaultEndpoint":
        if (!snapshot().endpoints.some((endpoint) => endpoint.url === action.url))
          return yield* Effect.fail(
            new RemoteError({ message: "That endpoint is no longer available." }),
          );
        yield* devices.save({ defaultEndpoint: action.url });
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
      case "tailscaleServe": {
        const settings = store.settings();
        const port = (action.on ? action.port : undefined) ?? settings.httpsPort ?? 443;
        if (!Number.isInteger(port) || port < 1 || port > 65535)
          return yield* Effect.fail(new RemoteError({ message: "Enter a port from 1 to 65535." }));
        if (settings.tailscaleServe && port !== (settings.httpsPort ?? 443))
          return yield* Effect.fail(
            new RemoteError({ message: "Disable Tailscale HTTPS before changing its port." }),
          );
        checked = 0;
        yield* checkTailscale;
        if (action.on && tailscale.state !== "ready")
          return yield* Effect.fail(
            new RemoteError({ message: "Install Tailscale on this computer and sign in first." }),
          );
        yield* waitFor((signal) =>
          tailscaleServe(run, gateway.ensure(), action.on === true, signal, port),
        );
        yield* devices.save({ tailscaleServe: action.on === true, httpsPort: port });
        if (!action.on && store.settings().network === "off") yield* gateway.set("off", needed());
        break;
      }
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
              yield* devices.save({ relay, inbox: next.mailbox?.name });
              const previous = relayed;
              relayed = next;
              if (previous) yield* previous.close;
            }),
          (next) => (next === relayed ? Effect.void : next.close),
        );
        break;
      }
      case "holdWebhooks": {
        const box = relayed?.mailbox;
        if (!box?.configure || typeof action.on !== "boolean")
          return yield* Effect.fail(
            new RemoteError({ message: "Connect to a relay that supports holding webhooks first." }),
          );
        const inbox = action.on ? (box.name ?? newSecret()) : undefined;
        yield* devices.save({ inbox });
        box.configure(inbox);
        break;
      }
      case "relayOff":
        relayed?.mailbox?.configure?.();
        if (relayed) yield* relayed.close;
        relayed = undefined;
        yield* devices.save({ relay: undefined, inbox: undefined });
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
        code = pairingCode(yield* attempt(() => store.createCode(action.label, action.scopes)));
        break;
      case "revokeLink":
        store.revokeLink(action.id);
        break;
      case "approval":
        if (typeof action.on !== "boolean")
          return yield* Effect.fail(new RemoteError({ message: "Invalid approval setting." }));
        yield* devices.save({ requireApproval: action.on });
        break;
      case "approve":
      case "deny": {
        const pending = store.pending.get(action.id);
        if (!pending)
          return yield* Effect.fail(new RemoteError({ message: "This request is no longer waiting." }));
        store.pending.delete(action.id);
        pending.finish(action.type === "approve");
        break;
      }
      case "revoke":
        yield* devices.revoke(String(action.id));
        gateway.disconnect(String(action.id));
        break;
      case "revokeAll":
        for (const { id } of store.devices()) {
          if (id === caller?.id) continue;
          yield* devices.revoke(id);
          gateway.disconnect(id);
        }
        break;
      default:
        return yield* Effect.fail(new RemoteError({ message: "Unknown request" }));
    }
    yield* checkTailscale;
    return yield* attempt((): AccessReply => {
      const reply = snapshot();
      if (caller) {
        reply.current = caller.id;
        reply.scopes = caller.scopes;
        if (!caller.scopes?.some((scope) => scope === "viewAccess" || scope === "manageAccess")) {
          reply.devices = reply.devices.filter((device) => device.id === caller.id);
          reply.pairingLinks = [];
          reply.requests = [];
          reply.endpoints = [];
          reply.relay = undefined;
          reply.relayPublicKey = undefined;
          reply.tailscale = { state: "missing" };
          reply.defaultEndpoint = undefined;
        }
      }
      return { ...reply, ...(code && { code }) };
    });
  }, changes.withPermit);
  return {
    access,
    webhookUrl(local: string) {
      const { relay, inbox } = store.settings();
      if (relay && inbox && relayed?.mailbox?.name === inbox)
        return relay.url + "/inbox/" + store.publicKey + "/" + inbox + new URL(local).pathname;
    },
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
    stopGuestLinks: guests.stopAll,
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
    listed: machines.listed,
    preferences: machines.preferences,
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
