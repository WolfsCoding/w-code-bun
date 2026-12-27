import { useEffect, useState } from "react";
import { Copy, Laptop, LogOut, Monitor, Server, Smartphone } from "@w-code/icons";
import type { ConnectSnapshot } from "@w-code/connect/types";
import type { Info } from "@w-code/contracts";
import type {
  AccessAction,
  AccessReply,
  AccessSnapshot,
  AlertMode,
  Device,
  NetworkMode,
  PairingCode,
  RelayState,
} from "@w-code/remote/types";
import { call, signOut } from "../app/api";
import { Segments } from "../ui/Segments";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { TextField } from "../ui/TextField";
import { Row } from "./Connections";
import "./access.css";

const modes: [NetworkMode, string][] = [
  ["off", "Off"],
  ["tailnet", "Tailscale"],
  ["lan", "Local network"],
];
export const modeDetail: Record<NetworkMode, string> = {
  off: "Only this computer can reach W Code.",
  tailnet: "Paired devices on your tailnet can reach W Code. Tailscale encrypts the connection.",
  lan: "Paired devices on your home or office network, and on your tailnet, can reach W Code. The local network connection is not encrypted, so others on that network could read it. Use it only on a network you trust.",
};
const alertModes: [AlertMode, string][] = [
  ["off", "Off"],
  ["private", "On"],
  ["named", "With names"],
];
const alertDetail: Record<AlertMode, string> = {
  off: "No alert leaves this computer. Turn them on to hear from it in the W Code app when an agent finishes, fails or needs an answer.",
  private:
    "Phones that turned alerts on hear that an agent finished, failed or needs an answer, and not which one. Alerts pass through Expo and Apple or Google.",
  named:
    "Alerts also show the thread's title and the project's name, on the lock screen too. Expo and Apple or Google can read them. They never hold messages, commands or file contents.",
};
export const tailscaleDetail = {
  missing: "Tailscale is not installed on this computer.",
  stopped: "Tailscale is installed but not connected. Open it and sign in.",
  ready: "Tailscale gives this computer an encrypted https:// address on your tailnet.",
};
export const linkKinds: Record<PairingCode["links"][number]["kind"], string> = {
  https: "Tailscale HTTPS",
  tailnet: "Tailscale",
  lan: "Local network",
  local: "This computer",
  relay: "Relay",
};
const icons: Record<Device["kind"], typeof Monitor> = {
  browser: Monitor,
  app: Smartphone,
  machine: Laptop,
};
const day = (time: number) => new Date(time).toLocaleDateString(undefined, { dateStyle: "medium" });

function Code({ code, done }: { code: PairingCode; done: () => void }) {
  const [chosen, choose] = useState(0);
  const [copied, setCopied] = useState<boolean>();
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((code.expires - now) / 1000));
  const link = code.links[chosen];
  if (!left)
    return (
      <Row title="This code expired" detail="Choose Pair a device to get a new one.">
        <button className="wc-action" onClick={done}>
          Close
        </button>
      </Row>
    );
  return (
    <div className="wc-pair">
      {link && (
        <img
          alt={"QR code for " + link.url.split("#")[0]}
          src={"data:image/svg+xml," + encodeURIComponent(link.qr)}
        />
      )}
      <div>
        <p>
          {link?.kind === "relay"
            ? "Scan this with the W Code app, or paste the link in W Code on another computer, under Add a machine. A browser cannot pair through a relay."
            : "Scan this with the other device, or open the address there and type the code."}
        </p>
        {code.links.length > 1 && (
          <Select
            label="Address"
            value={String(chosen)}
            options={code.links.map(
              ({ url, kind }, i) => [String(i), linkKinds[kind] + " · " + new URL(url).host] as const,
            )}
            onChange={(value) => choose(Number(value))}
          />
        )}
        {link?.kind !== "relay" && (
          <>
            {link && <code>{link.url.split("#")[0]}</code>}
            <output aria-label="Pairing code">{code.code}</output>
          </>
        )}
        <p>
          Works once, for {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} more. Whoever uses
          it can read your files, run commands and use your agents.
        </p>
        <div className="wc-actions">
          {link && (
            <button
              className="wc-action"
              onClick={() =>
                navigator.clipboard.writeText(link.url).then(
                  () => setCopied(true),
                  () => setCopied(false),
                )
              }
            >
              <Copy />
              <span aria-live="polite">
                {copied ? "Copied" : copied === false ? "Could not copy" : "Copy link"}
              </span>
            </button>
          )}
          <button className="wc-action" onClick={done}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

function useAccess(tick: unknown) {
  const [data, setData] = useState<AccessSnapshot>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<PairingCode & { known: Set<string> }>();
  function take(reply: AccessReply) {
    setData(reply);
    // The code did its work once a new device is there.
    setCode((shown) =>
      reply.code
        ? { ...reply.code, known: new Set(reply.devices.map((device) => device.id)) }
        : shown &&
            (reply.pairingLinks?.some((link) => link.id === shown.id) ??
              reply.devices.every((device) => shown.known.has(device.id)))
          ? shown
          : undefined,
    );
  }
  async function act(action: AccessAction) {
    setBusy(true);
    setError("");
    try {
      take(await call("access", action));
      return true;
    } catch (reason) {
      setError((reason as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  // The panel asks for its own state every two seconds while it is on screen, and this follows.
  useEffect(() => {
    let live = true;
    call("access", { type: "snapshot" }).then(
      (reply) => live && take(reply),
      (reason) => live && setError((reason as Error).message),
    );
    return () => {
      live = false;
    };
  }, [tick]);
  return { data, error, busy, code, act, hide: () => setCode(undefined) };
}

function Relay({ relay, act }: { relay?: RelayState; act: (action: AccessAction) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  if (relay)
    return (
      <Row
        title="Relay"
        detail={
          relay.state === "online"
            ? "Connected to " + relay.url
            : relay.state === "failed"
              ? relay.url + ": " + relay.error
              : "Connecting to " + relay.url + "…"
        }
      >
        <button className="wc-action" onClick={() => act({ type: "relayOff" })}>
          Turn off
        </button>
      </Row>
    );
  if (!open)
    return (
      <Row
        title="Relay"
        detail="Reach this computer from other networks through a relay you run. It passes on encrypted data and cannot read it."
      >
        <button className="wc-action" onClick={() => setOpen(true)}>
          Set up…
        </button>
      </Row>
    );
  return (
    <div className="wc-row wc-stack">
      <div>
        <strong>Relay</strong>
        <p>Run w-code relay on a machine that both sides can reach. It shows the access key.</p>
      </div>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (!(await act({ type: "relay", url, key }))) return;
          setOpen(false);
          setKey("");
        }}
      >
        <TextField
          size="sm"
          autoFocus
          aria-label="Relay address"
          placeholder="https://relay.example.com"
          spellCheck={false}
          autoComplete="off"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
        <TextField
          size="sm"
          type="password"
          aria-label="Access key"
          placeholder="Access key"
          autoComplete="off"
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
        <button type="button" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button className="wc-primary" disabled={!url.trim() || !key.trim()}>
          Connect
        </button>
      </form>
    </div>
  );
}

/** Who else may reach this computer's W Code, and how. */
export function RemoteAccess({ tick }: { tick: ConnectSnapshot }) {
  const { data, error, busy, code, act, hide } = useAccess(tick);
  const [confirm, setConfirm] = useState(false);
  if (!data)
    return (
      <section>
        <h2>Other devices</h2>
        <div className="wc-rows">
          <p className="wc-hint" role={error ? "alert" : "status"}>
            {error || "Checking remote access…"}
          </p>
        </div>
      </section>
    );
  const { devices, tailscale } = data;
  const reachable = data.endpoints.length > 0 || data.relay?.state === "online";
  return (
    <section aria-busy={busy} inert={busy}>
      <h2>
        Other devices
        <button className="wc-add" disabled={!reachable} onClick={() => act({ type: "code" })}>
          <Smartphone />
          Pair a device
        </button>
      </h2>
      <div className="wc-rows">
        {(error || data.problem) && (
          <p className="wc-hint wc-danger" role="alert">
            {error || data.problem}
          </p>
        )}
        {code && <Code key={code.code} code={code} done={hide} />}
        {data.requests?.map((device) => (
          <Row
            key={device.id}
            title={device.name}
            detail={"Approve only if the pairing code ends in " + device.confirmation + "."}
          >
            <button className="wc-action" onClick={() => act({ type: "deny", id: device.id })}>
              Deny
            </button>
            <button className="wc-primary" onClick={() => act({ type: "approve", id: device.id })}>
              Approve
            </button>
          </Row>
        ))}
        <div className="wc-row wc-stack">
          <div>
            <strong>Network access</strong>
            <p>{modeDetail[data.network]}</p>
            {data.endpoints
              .filter(({ kind }) => kind !== "https")
              .map(({ url }) => (
                <code key={url}>{url}</code>
              ))}
          </div>
          <Segments
            label="Network access"
            value={data.network}
            options={modes}
            onChange={(mode) => act({ type: "network", mode })}
          />
        </div>
        <Row
          title="Tailscale HTTPS"
          detail={
            data.tailscaleServe && tailscale.name
              ? (data.endpoints.find((endpoint) => endpoint.kind === "https")?.url ??
                tailscaleDetail.ready)
              : tailscaleDetail[tailscale.state]
          }
        >
          <Switch
            label="Tailscale HTTPS"
            disabled={tailscale.state !== "ready" && !data.tailscaleServe}
            checked={data.tailscaleServe}
            onChange={(on) => act({ type: "tailscaleServe", on })}
          />
        </Row>
        <Relay relay={data.relay} act={act} />
        <div className="wc-row wc-stack">
          <div>
            <strong>Phone alerts</strong>
            <p>{alertDetail[data.alerts]}</p>
          </div>
          <Segments
            label="Phone alerts"
            value={data.alerts}
            options={alertModes}
            onChange={(mode) => act({ type: "alerts", mode })}
          />
        </div>
        <Row
          title="Dev servers"
          detail={
            data.devServers
              ? "Paired devices can use the built-in browser and reach the local ports of this computer. That includes databases and other programs that ask for no password."
              : "Let paired devices open the dev servers that run on this computer, in the built-in browser or through a forwarded port."
          }
        >
          <Switch
            label="Dev servers"
            checked={data.devServers}
            onChange={(on) => act({ type: "devServers", on })}
          />
        </Row>
        {devices.map((device) => {
          const Icon = icons[device.kind];
          return (
            <div className="wc-row" key={device.id}>
              <div className="wc-machine">
                <i className={"wc-dot" + (device.online ? " online" : "")} />
                <Icon />
                <div>
                  <strong>{device.name}</strong>
                  <p>
                    Paired {day(device.created)} ·{" "}
                    {device.online ? "Connected" : "Last used " + day(device.seen)}
                  </p>
                </div>
              </div>
              <button
                className="wc-action wc-danger"
                aria-label={"Revoke " + device.name}
                onClick={() => act({ type: "revoke", id: device.id })}
              >
                Revoke
              </button>
            </div>
          );
        })}
        {!devices.length && (
          <p className="wc-hint">
            {reachable
              ? "No device is paired."
              : "No device is paired. Turn on network access or a relay to pair one."}
          </p>
        )}
        {devices.length > 1 &&
          (confirm ? (
            <Row title="Revoke every device?" detail="Each one needs a new code to come back.">
              <div className="wc-actions">
                <button autoFocus onClick={() => setConfirm(false)}>
                  Cancel
                </button>
                <button
                  className="wc-danger"
                  onClick={() => {
                    setConfirm(false);
                    void act({ type: "revokeAll" });
                  }}
                >
                  Revoke all
                </button>
              </div>
            </Row>
          ) : (
            <div className="wc-row">
              <span />
              <button className="wc-danger" onClick={() => setConfirm(true)}>
                Revoke all…
              </button>
            </div>
          ))}
      </div>
    </section>
  );
}

/** What a paired device sees in place of W Connect, which belongs to the host's own computer. */
export function PairedDevice({
  remote,
  browser,
}: {
  remote: NonNullable<Info["remote"]>;
  browser: boolean;
}) {
  const [error, setError] = useState("");
  return (
    <div className="wc-connect wc-compact">
      <div className="panel-title row">
        <Server />
        Connection
      </div>
      <div className="wc-body scroll">
        <div className="wc-page">
          <section>
            <div className="wc-rows">
              <Row
                title={remote.host}
                detail={
                  "Files, terminals and agents run there. It knows this device as “" +
                  remote.device +
                  "”."
                }
              >
                <button
                  className="wc-action"
                  onClick={() => signOut().catch(() => setError("Could not reach " + remote.host + "."))}
                >
                  <LogOut />
                  Sign out
                </button>
              </Row>
              <Row
                title="Dev servers"
                detail={
                  browser
                    ? "The built-in browser shows pages of " + remote.host + ", localhost included."
                    : "Not shared. To open its dev servers here, turn on Dev servers there, under W Connect → Sharing & access, or run w-code network dev-servers on."
                }
              />
              {error && (
                <p className="wc-hint wc-danger" role="alert">
                  {error}
                </p>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
