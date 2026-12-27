import { useState } from "react";
import { Check } from "@w-code/icons";
import type { AccessAction, AccessSnapshot, NetworkMode } from "@w-code/remote/types";
import { call } from "../app/api";
import { linkKinds, modeDetail, tailscaleDetail } from "../connect/Access";
import { Button } from "../ui/Button";
import { ConfirmDialog, DialogButton, type Confirmation } from "../ui/dialogs";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { TextField } from "../ui/TextField";
import { Row } from "./Controls";
import { AccessDialog, CopyValue } from "./Pairing";
import type { Sharing } from "./useSharing";

type Props = { sharing: Sharing; data: AccessSnapshot };
export function Network({ sharing, data }: Props) {
  const [dialog, show] = useState<"network" | "https" | "relay">();
  const [confirm, ask] = useState<Confirmation>();
  const [mode, choose] = useState<NetworkMode>("lan");
  const [port, change] = useState(String(data.httpsPort ?? 443));
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [expand, more] = useState(false);
  const close = () => {
    show(undefined);
    sharing.clear();
    setKey("");
  };
  const act = (action: AccessAction) => sharing.run(() => call("access", action));
  const disable = (title: string, description: string, action: AccessAction) =>
    ask({
      title: "Disable " + title + "?",
      description,
      confirmLabel: "Disable",
      destructive: true,
      onConfirm: () => act(action),
    });
  const network = data.network !== "off";
  const validPort = Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535;
  const { tailscale, relay, endpoints } = data;
  const submit = async () => {
    if (!dialog) return;
    const ok = await act(
      dialog === "https"
        ? { type: "tailscaleServe", on: true, port: Number(port) }
        : dialog === "relay"
          ? { type: "relay", url, key }
          : { type: "network", mode },
    );
    if (ok) close();
  };
  return (
    <>
      <Row
        id="network-access"
        title="Network access"
        description={
          data.problem ||
          (network ? (
            <>
              Reachable at {endpoints[0]?.url ?? "no network address"}{" "}
              {endpoints.length > 1 && (
                <Button size="xs" variant="ghost" onClick={() => more(!expand)}>
                  {expand ? "Hide" : "+" + (endpoints.length - 1)}
                </Button>
              )}
            </>
          ) : (
            "Let your other devices connect to W Code over the network. Pair devices to give them access."
          ))
        }
      >
        <Switch
          label="Enable network access"
          checked={network}
          onChange={(on) =>
            on
              ? show("network")
              : disable(
                  "network access",
                  "Devices using a direct network address will disconnect. Their paired sessions will be kept.",
                  { type: "network", mode: "off" },
                )
          }
        />
      </Row>
      {endpoints
        .filter((_, index) => expand || index === 0)
        .map(({ kind, url }, i) => (
          <Row key={url} id={"endpoint-" + i} title={linkKinds[kind]} description={url}>
            {data.defaultEndpoint === url ? (
              <span className="access-default">
                <Check />
                Default
              </span>
            ) : (
              <Button variant="outline" size="xs" onClick={() => act({ type: "defaultEndpoint", url })}>
                Set as default
              </Button>
            )}
            <CopyValue value={url} />
          </Row>
        ))}
      <Row
        id="tailscale-https"
        title="Tailscale HTTPS"
        description={
          data.tailscaleServe
            ? (endpoints.find((endpoint) => endpoint.kind === "https")?.url ??
              tailscaleDetail[tailscale.state])
            : tailscaleDetail[tailscale.state]
        }
      >
        <Switch
          label="Enable Tailscale HTTPS"
          checked={data.tailscaleServe}
          disabled={!data.tailscaleServe && tailscale.state !== "ready"}
          onChange={() =>
            data.tailscaleServe
              ? disable("Tailscale HTTPS", "Stop serving this backend through Tailscale Serve.", {
                  type: "tailscaleServe",
                  on: false,
                })
              : show("https")
          }
        />
      </Row>
      <Row
        id="w-connect"
        title="W Connect"
        description={
          relay
            ? relay.url + " · " + (relay.error ?? relay.state)
            : "Make this environment available to your other devices through a W Code relay."
        }
      >
        <Switch
          label="Enable W Connect"
          checked={!!relay}
          onChange={(on) =>
            on
              ? show("relay")
              : disable(
                  "W Connect",
                  "Devices and guests using the relay will disconnect. You will need the relay key to reconnect.",
                  { type: "relayOff" },
                )
          }
        />
      </Row>
      {data.holdWebhooks !== undefined && (
        <Row
          id="hold-webhooks-while-offline"
          title="Hold webhooks while offline"
          description="Keep requests sent to relay webhook URLs in memory for up to 24 hours, then deliver them when this machine reconnects."
        >
          <Switch
            label="Hold webhook requests while this environment is offline"
            checked={data.holdWebhooks}
            onChange={(on) =>
              ask({
                title: on ? "Hold webhooks while offline?" : "Stop holding webhooks?",
                description: on
                  ? "Scheduled tasks will show relay URLs. The relay can read requests and their secret URLs. Use only a relay you trust. Existing local URLs still work."
                  : "Relay webhook URLs will stop working and the relay will discard pending requests. Local URLs still work.",
                confirmLabel: on ? "Enable" : "Disable",
                destructive: !on,
                onConfirm: () => act({ type: "holdWebhooks", on }),
              })
            }
          />
        </Row>
      )}
      {dialog && (
        <AccessDialog
          title={
            dialog === "https"
              ? "Set up Tailscale HTTPS?"
              : dialog === "network"
                ? "Enable network access?"
                : "Set up W Connect"
          }
          sharing={sharing}
          close={close}
          actions={
            <>
              <DialogButton disabled={sharing.busy} onClick={close}>
                Cancel
              </DialogButton>
              <DialogButton
                variant="primary"
                disabled={
                  sharing.busy ||
                  (dialog === "https" && !validPort) ||
                  (dialog === "relay" && (!url.trim() || !key.trim()))
                }
                onClick={submit}
              >
                {sharing.busy ? "Applying…" : dialog === "relay" ? "Connect" : "Enable"}
              </DialogButton>
            </>
          }
        >
          {dialog === "network" ? (
            <>
              <Select
                label="Network"
                value={mode}
                options={[
                  ["lan", "Local network"],
                  ["tailnet", "Tailscale"],
                ]}
                onChange={choose}
              />
              <p>{modeDetail[mode]}</p>
            </>
          ) : dialog === "https" ? (
            <>
              <p>W Code will ask Tailscale Serve to proxy HTTPS traffic to this backend.</p>
              <label>
                HTTPS port
                <TextField
                  type="number"
                  min={1}
                  max={65535}
                  value={port}
                  onChange={(e) => change(e.target.value)}
                />
              </label>
              {!validPort && <p role="alert">Enter a port from 1 to 65535.</p>}
              <div>
                HTTPS endpoint
                <p>
                  {tailscale.name
                    ? "https://" + tailscale.name + (Number(port) === 443 ? "" : ":" + port)
                    : "Pending MagicDNS endpoint"}
                </p>
              </div>
            </>
          ) : (
            <>
              <p>
                Run <code>w-code relay</code> on a machine both devices can reach. Enter its address and
                access key here.
              </p>
              <label>
                Relay address
                <TextField
                  autoComplete="off"
                  placeholder="https://relay.example.com"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </label>
              <label>
                Access key
                <TextField
                  autoComplete="off"
                  type="password"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                />
              </label>
            </>
          )}
        </AccessDialog>
      )}
      {confirm && <ConfirmDialog dialog={confirm} close={() => ask(undefined)} />}
    </>
  );
}

export function WslBackend({ sharing, canRestart }: { sharing: Sharing; canRestart?: boolean }) {
  const machines = sharing.data?.machines;
  const options = machines?.distros ?? [];
  const active = machines?.machines.find((m) => m.kind === "wsl" && m.connected);
  const [picked, pick] = useState<string>();
  const [confirm, ask] = useState<Confirmation>();
  const distro = picked ?? active?.target ?? options[0];
  const disable = (id: string) => call("machines", { type: "settings", id, patch: { disabled: true } });
  const start = async (name: string) => {
    const saved = machines?.machines.find((m) => m.kind === "wsl" && m.target === name);
    const { url } = await call("machines", { type: "wsl", distro: name });
    if (saved?.disabled)
      await call("machines", { type: "settings", id: saved.id, patch: { disabled: false } });
    if (url) window.open(url, "_blank", "noopener,noreferrer");
  };
  if (!options.length && !active) return null;
  return (
    <>
      <Row
        id="wsl-backend"
        title="WSL backend"
        description="Run the selected WSL distro alongside Windows. Projects remain on their current filesystem."
      >
        <Select
          label="WSL distribution"
          value={distro}
          options={options.map((name) => [name, name] as const)}
          onChange={(name) => {
            if (!active) return pick(name);
            ask({
              title: "Switch WSL distribution?",
              description: "Open " + name + " and disconnect " + active.target + ".",
              confirmLabel: "Switch distro",
              onConfirm: () =>
                sharing.run(async () => {
                  await start(name);
                  pick(name);
                  await disable(active.id);
                }),
            });
          }}
        />
        <Switch
          label="Enable WSL backend"
          checked={!!active}
          onChange={(on) =>
            ask(
              on
                ? {
                    title: "Enable WSL backend?",
                    description: "Start W Code in " + distro + " and open its workbench.",
                    confirmLabel: "Enable",
                    onConfirm: () => sharing.run(() => start(distro)),
                  }
                : {
                    title: "Disable WSL backend?",
                    description: "Disconnect " + active?.target + " and close its port forwards.",
                    confirmLabel: "Disable WSL",
                    destructive: true,
                    onConfirm: () => sharing.run(() => disable(active!.id)),
                  },
            )
          }
        />
      </Row>
      {canRestart && active && (
        <Row
          id="wsl-only"
          title="WSL only"
          description="Stop the Windows backend and use the WSL workbench. You can re-enable Windows from the environment picker."
        >
          <Switch
            label="Run WSL only"
            checked={false}
            onChange={() =>
              ask({
                title: "Run only the WSL backend?",
                description:
                  "W Code will restart without the Windows backend. Windows projects will be unavailable until you turn it back on.",
                confirmLabel: "Restart and enable",
                onConfirm: () => sharing.run(() => call("localEnvironment", false, active.id)),
              })
            }
          />
        </Row>
      )}
      {confirm && <ConfirmDialog dialog={confirm} close={() => ask(undefined)} />}
    </>
  );
}
