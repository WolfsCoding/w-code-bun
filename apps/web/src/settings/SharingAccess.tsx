// Adapted from T3 Code's ConnectionsSettings and AccessSettingsSection. See NOTICE.md.
import { useLayoutEffect, useRef, useState } from "react";
import {
  ChevronRight,
  Cloud,
  Ellipsis,
  Laptop,
  Monitor,
  Pencil,
  Pin,
  PinOff,
  Server,
} from "@w-code/icons";
import type { Info } from "@w-code/contracts";
import {
  clientPermissions,
  standardScopes,
  type AccessAction,
  type MachinePreferences,
} from "@w-code/remote/types";
import { AboutVersion } from "./AboutVersion";
import { call, signOut } from "../app/api";
import { Button } from "../ui/Button";
import { ActionMenu, DialogButton } from "../ui/dialogs";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { TextField } from "../ui/TextField";
import { Group, Row } from "./Controls";
import { AccessClients } from "./AccessClients";
import { Network, WslBackend } from "./AccessNetwork";
import { AccessDialog, CopyValue } from "./Pairing";
import {
  canManage,
  grants,
  requestAccess,
  useSharing,
  type Environment,
  type Sharing,
} from "./useSharing";
import "./sharing.css";

const icons = { desktop: Monitor, laptop: Laptop, server: Server, cloud: Cloud };
const iconNames = Object.keys(icons) as (keyof typeof icons)[];
function MachineMenu({ env, sharing }: { env: Environment; sharing: Sharing }) {
  const [anchor, set] = useState<HTMLElement>();
  const [name, edit] = useState<string>();
  const prefs = env.machine ?? sharing.data?.machines?.local;
  const update = (patch: MachinePreferences) =>
    call("machines", { type: "settings", id: env.id, patch });
  const save = async () => {
    const label = name?.trim();
    if (!label) return;
    const ok = await sharing.run(async () => {
      if (env.id) await update({ alias: label });
      else await call("access", { type: "rename", label });
    });
    if (ok) edit(undefined);
  };
  return (
    <>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="More actions for this machine"
        onClick={(e) => set(e.currentTarget)}
      >
        <Ellipsis />
      </Button>
      {anchor && (
        <ActionMenu
          label="More actions for this machine"
          anchor={anchor}
          align="end"
          onClose={() => set(undefined)}
          items={[
            {
              label: prefs?.pinned ? "Unpin" : "Pin",
              icon: prefs?.pinned ? <PinOff /> : <Pin />,
              action: () => sharing.run(() => update({ pinned: !prefs?.pinned })),
            },
            {
              label: "Environment icon",
              icon: <Monitor />,
              children: iconNames.map((icon) => {
                const Icon = icons[icon];
                return {
                  label: icon[0].toUpperCase() + icon.slice(1),
                  checked: (prefs?.icon ?? "desktop") === icon,
                  icon: <Icon />,
                  action: () => sharing.run(() => update({ icon })),
                };
              }),
            },
            { label: "Rename…", icon: <Pencil />, action: () => edit(env.label) },
          ]}
        />
      )}
      {name !== undefined && (
        <AccessDialog
          title="Rename environment"
          close={() => edit(undefined)}
          sharing={sharing}
          actions={
            <>
              <DialogButton onClick={() => edit(undefined)}>Cancel</DialogButton>
              <DialogButton variant="primary" disabled={!name.trim() || sharing.busy} onClick={save}>
                Rename
              </DialogButton>
            </>
          }
        >
          <label>
            Name
            <TextField
              data-initial-focus
              value={name}
              onChange={(e) => edit(e.target.value)}
              maxLength={80}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) void save();
              }}
            />
          </label>
        </AccessDialog>
      )}
    </>
  );
}

function Mcp({ sharing, close }: { sharing: Sharing; close: () => void }) {
  const url = sharing.data?.outside?.url;
  const [app, choose] = useState("Claude Code");
  const commands =
    app === "Claude Code"
      ? "claude mcp add --scope user --transport http wcode " + url + "\nclaude mcp login wcode"
      : app === "Codex"
        ? "codex mcp add wcode --url " + url + "\ncodex mcp login wcode"
        : url;
  return (
    <AccessDialog
      title="Use W Code in another app (MCP)"
      sharing={sharing}
      close={close}
      actions={<DialogButton onClick={close}>Done</DialogButton>}
    >
      <div className="access-line">
        <div>
          Use W Code from other agents (MCP)
          <p>
            Let agents on this computer ask to read, start and message threads. You approve each sign-in.
          </p>
        </div>
        <Switch
          label="Use W Code from other agents (MCP)"
          checked={!!url}
          onChange={(on) => sharing.run(() => call("outsideAgents", { type: "turn", on }))}
        />
      </div>
      {url && commands && (
        <>
          <Select
            label="App"
            value={app}
            options={["Claude Code", "Codex", "Other MCP clients"].map((name) => [name, name] as const)}
            onChange={choose}
          />
          <p>
            {app === "Other MCP clients"
              ? "Add this URL to your MCP client."
              : "Run these commands in a terminal on this machine."}
          </p>
          <pre>{commands}</pre>
          <div className="access-actions">
            <CopyValue value={commands} />
          </div>
          <p>Compare the code in your browser with the one in W Code before allowing access.</p>
        </>
      )}
    </AccessDialog>
  );
}

function Permissions({ environments }: { environments: Environment[] }) {
  return (
    <div className="access-table scroll">
      <table aria-label="Your permissions">
        <thead>
          <tr>
            <th>Permission</th>
            {environments.map((env) => (
              <th key={env.id}>{env.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {standardScopes.map((scope) => (
            <tr key={scope}>
              <td>{clientPermissions[scope][0]}</td>
              {environments.map((env) => (
                <td key={env.id}>
                  {!env.access ? "Offline" : grants(env.access).includes(scope) ? "Allowed" : "Denied"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function AccessOptions({ environments, sharing }: { environments: Environment[]; sharing: Sharing }) {
  const write = environments.filter(canManage);
  const connect = environments.some((env) => !env.id) ? sharing.data?.connect : undefined;
  const toggle = (
    id: string,
    title: string,
    label: string,
    description: string,
    read: (env: Environment) => boolean,
    action: (on: boolean) => AccessAction,
  ) => {
    const count = write.filter(read).length;
    const mixed = count > 0 && count !== write.length;
    return (
      <Row
        id={id}
        title={title}
        description={
          <>
            {description}
            {mixed && (
              <small>
                On for {count} of {write.length} environments.
              </small>
            )}
          </>
        }
      >
        <Switch
          label={label}
          disabled={!write.length}
          checked={!!count && !mixed}
          mixed={mixed}
          onChange={(on) =>
            sharing.run(async () => {
              const targets = write.filter((env) => read(env) !== on);
              const results = await Promise.allSettled(
                targets.map((env) => requestAccess(env.id, action(on), sharing.paired)),
              );
              const failed = targets.filter((_, i) => results[i].status === "rejected");
              if (failed.length)
                throw Error(
                  "Could not update " + failed.map((env) => env.label).join(", ") + ". Try again.",
                );
            })
          }
        />
      </Row>
    );
  };
  return (
    <>
      {connect?.desktop && (
        <>
          <Row
            id="discoverable"
            title="Discoverable on this desktop"
            description="Other windows in this desktop session can request your active job count. Turning this off revokes access."
          >
            <Switch
              label="Discoverable on this desktop"
              checked={connect.visible}
              onChange={(value) => sharing.run(() => call("connect", { type: "share", value }))}
            />
          </Row>
        </>
      )}
      {toggle(
        "connect-device-approval",
        "Require approval for new devices",
        "Require approval for new devices",
        "Devices using a pairing code wait up to two minutes for someone already connected to approve them.",
        (env) => !!env.access!.requireApproval,
        (on) => ({ type: "approval", on }),
      )}
      {toggle(
        "publish-agent-activity",
        "Publish agent activity",
        "Publish agent activity to mobile clients",
        "Send activity to mobile notifications without W Connect.",
        (env) => env.access!.alerts !== "off",
        (on) => ({ type: "alerts", mode: on ? "private" : "off" }),
      )}
      {toggle(
        "preview-tunnel",
        "Preview tunnel",
        "Allow the preview tunnel",
        "Let other devices open this machine’s local servers in the built-in browser or through port forwarding. This includes services that don’t ask for a password.",
        (env) => env.access!.devServers,
        (on) => ({ type: "devServers", on }),
      )}
    </>
  );
}

export function SharingAccess({ info, target }: { info: Info; target?: string }) {
  const sharing = useSharing(info);
  const { data, error, run } = sharing;
  const [choice, select] = useState(target && target !== "all-clients" ? "" : "all");
  const [dialog, show] = useState<"permissions" | "mcp">();
  const found = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!target) {
      found.current = undefined;
      return;
    }
    if (!data || found.current === target) return;
    if (choice && target !== "all-clients") {
      select("");
      return;
    }
    const row =
      document.getElementById("pref-" + target) ??
      document.getElementById("pref-connections-environment");
    if (!row) return;
    found.current = target;
    row.scrollIntoView({ block: "center" });
    if (!document.querySelector(".pref-search input:focus")) row.focus({ preventScroll: true });
  }, [data, target, choice]);
  const close = () => {
    sharing.clear();
    show(undefined);
  };
  const failure = error && (
    <div role="alert" className="access-line">
      <span>{error}</span>
      <Button variant="outline" onClick={() => run(async () => {})}>
        Try again
      </Button>
    </div>
  );
  if (!data) return failure || <p role="status">Checking access…</p>;
  const { environments: all, machines, outside } = data;
  const env = all.length === 1 ? all[0] : all.find((item) => item.id === choice);
  const environments = env ? [env] : all;
  const local = env && !env.id && !sharing.paired;
  const Icon = icons[(env?.machine ?? machines?.local)?.icon ?? "desktop"];
  const mcp = () => show("mcp");
  const scope = all.length > 1 && (
    <div className="pref-scope">
      Showing access for
      <Select
        label="Environment"
        value={choice}
        onChange={select}
        options={[
          ["all", "All environments"],
          ...all.map((item) => {
            const prefs = item.machine ?? machines?.local;
            const Glyph = icons[prefs?.icon ?? "desktop"];
            return [
              item.id,
              item.label + (item.machine && !item.machine.connected ? " · Offline" : ""),
              <Glyph />,
            ] as const;
          }),
        ]}
      />
    </div>
  );
  if (!env && choice !== "all")
    return (
      <div className="access-line">
        This environment is no longer available.
        <Button onClick={() => select("all")}>All environments</Button>
      </div>
    );
  return (
    <div className="access-settings" aria-busy={sharing.busy}>
      {scope}
      {!dialog && failure}
      {environments
        .filter((item) => item.machine && !item.access)
        .map((item) => (
          <Row
            key={item.id}
            id={"offline-" + item.id}
            title={item.label}
            description={
              item.error ??
              (item.machine?.connected
                ? "Checking…"
                : "Connect this environment to manage who can access it.")
            }
          >
            <Button
              variant="outline"
              disabled={sharing.busy}
              onClick={() => run(() => call("machines", { type: "check", id: item.id }))}
            >
              {item.error ? "Try again" : "Connect"}
            </Button>
          </Row>
        ))}
      <AccessClients
        key={choice}
        environments={environments}
        sharing={sharing}
        openMcp={mcp}
        select={select}
      />
      {!env ? (
        <Group
          title="Settings"
          description="A change applies to every environment that is connected and allows it."
        >
          <AccessOptions {...{ environments, sharing }} />
          <Row
            id="your-permissions"
            title="Your permissions"
            description={
              "You can manage access on " +
              environments.filter(canManage).length +
              " of " +
              all.length +
              " environments."
            }
          >
            <Button variant="outline" onClick={() => show("permissions")}>
              Show
            </Button>
          </Row>
        </Group>
      ) : (
        <section id="pref-connections-environment" tabIndex={-1}>
          <div className="pref-heading">
            <h2>
              <Icon />
              {env.label}
              {(env.machine ?? machines?.local)?.pinned && <Pin aria-label="Pinned" />}
            </h2>
            {machines && <MachineMenu key={env.id} env={env} sharing={sharing} />}
          </div>
          <div className="pref-group">
            {local && <AboutVersion info={info} address={location.origin} />}
            {local && env.access && <Network sharing={sharing} data={env.access} />}
            {local && info.windows && <WslBackend sharing={sharing} canRestart={info.canRestartLocal} />}
            {local && outside && (
              <Row
                id="mcp-url"
                title="MCP URL"
                description={
                  outside.url
                    ? "Give this URL to an agent running on this machine: " + outside.url
                    : "Let an agent running on this machine ask for access to W Code."
                }
              >
                {outside.url ? (
                  <CopyValue value={outside.url} />
                ) : (
                  <Button variant="outline" onClick={mcp}>
                    Setup
                  </Button>
                )}
              </Row>
            )}
            {env.access ? (
              <AccessOptions {...{ environments, sharing }} />
            ) : (
              !env.id && (
                <Row
                  id="unavailable"
                  title="Remote access unavailable"
                  description="Open the built-in workbench to manage this machine’s sharing settings."
                />
              )
            )}
            {env.access && (
              <details className="access-permissions">
                <summary>
                  Permissions
                  <ChevronRight />
                </summary>
                <Permissions environments={environments} />
              </details>
            )}
            {sharing.paired && (
              <Row id="sign-out" title={info.remote!.device!} description="This device">
                <Button variant="outline" onClick={() => run(signOut)}>
                  Sign out
                </Button>
              </Row>
            )}
          </div>
        </section>
      )}
      {dialog === "permissions" && (
        <AccessDialog
          title="Your permissions"
          description="What this client may do on each environment."
          close={close}
          sharing={sharing}
        >
          <Permissions environments={environments} />
        </AccessDialog>
      )}
      {dialog === "mcp" && <Mcp sharing={sharing} close={close} />}
    </div>
  );
}
