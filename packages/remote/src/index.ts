import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { renderSVG } from "uqr";
import { osSecrets, type SecretStore } from "@w-code/connect/secrets";
import { expoPush, phoneAlerts, type PushSender } from "./alerts";
import { createGateway, type GatewayDeps } from "./gateway";
import type { HostKind } from "./control";
import { guestLinks } from "./guests";
import { machineStore } from "./machines";
import { outsideAgents } from "./outsideAgents";
import { exec, tailscaleServe, tailscaleStatus, type Exec } from "./network";
import { hold, runtimeOf, type Hold, type Runtime } from "./reach";
import { remoteStore } from "./store";
import type {
  AccessAction,
  AccessReply,
  AccessSnapshot,
  GuestAction,
  GuestReply,
  OutsideAction,
  OutsideReply,
  PairingCode,
  RelayState,
  TailscaleStatus,
} from "./types";
import { joinRelay, relayUrl } from "./viaRelay";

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
  guests: Pick<Parameters<typeof guestLinks>[1], "thread" | "title" | "changed">;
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
export function createRemote(db: Database, options: RemoteOptions, deps: Deps) {
  const run = options.exec ?? exec;
  const store = remoteStore(db, options.now);
  let tailscale: TailscaleStatus = { state: "missing" };
  let checked = 0;
  let closed = false;
  const alerts = phoneAlerts(db, {
    host: store.id,
    mode: () => store.settings().alerts ?? "off",
    devices: store.devices,
    send: options.push ?? expoPush(),
  });
  const guests = guestLinks(db, {
    ...deps.guests,
    folder: join(options.profile, "guest-files"),
    now: options.now,
  });
  const outside = outsideAgents(db, {
    ...deps.outside,
    store,
    changed: deps.guests.changed,
    now: options.now,
  });
  const gateway = createGateway({
    ...deps,
    guest: guests.answer,
    outside: outside.answer,
    store,
    tailnetName: () => tailscale.name,
    bind: options.bind,
    loopback: options.loopback,
  });
  const secrets = options.machineSecrets ?? ((id) => osSecrets(options.profile, "machine-" + id));
  let runtime: Promise<Runtime> | undefined;
  const machines = machineStore(db, {
    own: { id: store.id, label: () => store.label },
    run,
    hold: options.hold ?? hold,
    secrets,
    runtime: () => (runtime ??= runtimeOf(deps.assets).finally(() => (runtime = undefined))),
    open: options.openMachine,
  });

  async function checkTailscale() {
    if (checked && Date.now() - checked < 30_000) return;
    tailscale = await tailscaleStatus(run);
    checked = Date.now();
  }
  let relayed: ReturnType<typeof joinRelay> | undefined;
  const joinAt = (relay: { url: string; key: string }) =>
    joinRelay(relay, { publicKey: store.publicKey, privateKey: store.privateKey }, () =>
      gateway.ensure(),
    );
  const needed = () => !!store.settings().tailscaleServe || !!store.settings().relay || outside.isOn();
  const started = (async () => {
    const { network, relay } = store.settings();
    if (network === "off" && !needed()) return;
    if (relay) relayed = joinAt(relay);
    await checkTailscale();
    if (!closed) await gateway.set(network, needed());
  })().catch((error) => console.error("Could not start remote access.", error));

  function snapshot(): AccessSnapshot {
    const { network, tailscaleServe = false } = store.settings();
    return {
      label: store.label,
      network,
      port: gateway.port,
      endpoints: gateway.endpoints(tailscale.name, tailscaleServe),
      tailscale,
      tailscaleServe,
      ...(relayed && { relay: relayed.state }),
      alerts: store.settings().alerts ?? "off",
      devServers: !!store.settings().devServers,
      devices: store.devices().map((device) => ({ ...device, online: gateway.online(device.id) })),
      problem: gateway.problem,
    };
  }
  function pairingCode(): PairingCode {
    const { endpoints, relay } = snapshot();
    const { code, expires } = store.createCode();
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
  async function access(action: AccessAction): Promise<AccessReply> {
    if (closed || !action || typeof action !== "object") throw Error("Unknown request");
    await started;
    let code: PairingCode | undefined;
    switch (action.type) {
      case "snapshot":
        break;
      case "network":
        if (!["off", "tailnet", "lan"].includes(action.mode)) throw Error("Unknown network access");
        if (action.port !== undefined) store.save({ port: checkedPort(action.port) });
        checked = 0;
        await checkTailscale();
        store.save({ network: action.mode });
        await gateway.set(action.mode, needed());
        break;
      case "tailscaleServe":
        checked = 0;
        await checkTailscale();
        if (action.on && tailscale.state !== "ready")
          throw Error("Install Tailscale on this computer and sign in first.");
        await tailscaleServe(run, gateway.ensure(), action.on === true);
        store.save({ tailscaleServe: action.on === true });
        if (!action.on && store.settings().network === "off") await gateway.set("off", needed());
        break;
      case "relay": {
        const relay = { url: relayUrl(action.url), key: String(action.key).trim() };
        const next = joinAt(relay);
        const { state, error } = await next.settled;
        if (closed || state !== "online") {
          next.close();
          throw Error(error ?? "Could not join the relay.");
        }
        relayed?.close();
        relayed = next;
        store.save({ relay });
        gateway.ensure();
        break;
      }
      case "relayOff":
        relayed?.close();
        relayed = undefined;
        store.save({ relay: undefined });
        if (store.settings().network === "off") await gateway.set("off", needed());
        break;
      case "alerts":
        if (!["off", "private", "named"].includes(action.mode)) throw Error("Unknown alerts");
        store.save({ alerts: action.mode });
        break;
      case "devServers":
        if (typeof action.on !== "boolean") throw Error("Unknown request");
        store.save({ devServers: action.on });
        gateway.reload();
        break;
      case "code":
        await checkTailscale();
        if (!gateway.running) gateway.ensure();
        code = pairingCode();
        break;
      case "revoke":
        store.revoke(String(action.id));
        gateway.disconnect(String(action.id));
        break;
      case "revokeAll":
        for (const { id } of store.devices()) {
          store.revoke(id);
          gateway.disconnect(id);
        }
        break;
      default:
        throw Error("Unknown request");
    }
    await checkTailscale();
    return { ...snapshot(), ...(code ? { code } : {}) };
  }
  return {
    access,
    async guests(action: GuestAction): Promise<GuestReply> {
      await started;
      const { endpoints, relay } = snapshot();
      const relayProblem = relay && guestProblem(relay);
      if (action?.type === "share" && !endpoints.length && (!relay || relayProblem))
        throw Error(
          relayProblem ?? "Turn on network access or a relay under W Connect → Sharing & access first.",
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
    },
    /** Agents on this computer that use W Code from outside. */
    async outside(action: OutsideAction): Promise<OutsideReply> {
      await started;
      outside.act(action);
      if (action.type === "turn" && action.on) gateway.ensure();
      if (action.type === "turn" && !action.on && store.settings().network === "off" && !needed())
        await gateway.set("off", false);
      return {
        ...outside.state(),
        ...(outside.isOn() && { url: `http://127.0.0.1:${gateway.port}/mcp` }),
      };
    },
    guestFile: guests.file,
    alerts,
    /** Whether paired devices may use the built-in browser and reach local ports. */
    get devServers() {
      return !!store.settings().devServers;
    },
    port: () => gateway.port,
    label: () => store.label,
    /** The gateway's loopback port. It starts the gateway when none runs. */
    async gatewayPort(wanted?: number) {
      await started;
      // WSL shares its ports with Windows, so the first time Windows says which one is free there.
      if (wanted && !gateway.running && !store.settings().port)
        store.save({ port: checkedPort(wanted) });
      return { port: gateway.ensure(), id: store.id, label: store.label };
    },
    machines: machines.machines,
    machineLabel: machines.label,
    askMachine: machines.ask,
    async close() {
      closed = true;
      outside.close();
      relayed?.close();
      machines.close();
      await gateway.stop();
    },
  };
}
export type Remote = ReturnType<typeof createRemote>;
