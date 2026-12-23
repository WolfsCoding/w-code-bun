import type { Database } from "bun:sqlite";
import { renderSVG } from "uqr";
import { createGateway, type GatewayDeps } from "./gateway";
import type { HostKind } from "./control";
import { exec, tailscaleServe, tailscaleStatus, type Exec } from "./network";
import { cleanName, remoteStore } from "./store";
import type { AccessAction, AccessReply, AccessSnapshot, PairingCode, TailscaleStatus } from "./types";

export type RemoteOptions = {
  /** The folder that gets host.json, for the `w-code` command. */
  profile: string;
  /** What runs this host. The desktop app unless told. */
  kind?: HostKind;
  /** Runs `tailscale`, `ssh` and `wsl`. Tests pass their own. */
  exec?: Exec;
  now?: () => number;
  /** Ends the process, for a host that is one. */
  stop?: () => void;
  bind?: GatewayDeps["bind"];
};
type Deps = Pick<GatewayDeps, "asset" | "call" | "upgrade" | "websocket">;

/** Paired devices and the gateway of one host. */
export function createRemote(db: Database, options: RemoteOptions, deps: Deps) {
  const run = options.exec ?? exec;
  const store = remoteStore(db, options.now);
  let tailscale: TailscaleStatus = { state: "missing" };
  let checked = 0;
  let closed = false;
  const gateway = createGateway({
    ...deps,
    store,
    tailnetName: () => tailscale.name,
    bind: options.bind,
  });

  async function checkTailscale() {
    if (checked && Date.now() - checked < 30_000) return;
    tailscale = await tailscaleStatus(run);
    checked = Date.now();
  }
  const needed = () => !!store.settings().tailscaleServe;
  const started = (async () => {
    const { network, tailscaleServe } = store.settings();
    if (network === "off" && !tailscaleServe) return;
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
      devices: store.devices().map((device) => ({ ...device, online: gateway.online(device.id) })),
      problem: gateway.problem,
    };
  }
  function pairingCode(): PairingCode {
    const { endpoints } = snapshot();
    const { code, expires } = store.createCode();
    const links = endpoints.map(({ url, kind }) => ({ url: url + "/pair#" + code, kind }));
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
        if (action.port !== undefined) {
          if (!Number.isInteger(action.port) || action.port < 1024 || action.port > 65535)
            throw Error("Pick a port from 1024 to 65535.");
          store.save({ port: action.port });
        }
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
      case "rename":
        store.save({ label: cleanName(action.label, "") || undefined });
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
    label: () => store.label,
    /** The gateway's loopback port. It starts the gateway when none runs. */
    async gatewayPort() {
      await started;
      return { port: gateway.ensure(), id: store.id };
    },
    async close() {
      closed = true;
      await gateway.stop();
    },
  };
}
export type Remote = ReturnType<typeof createRemote>;
