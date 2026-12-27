import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Cloud,
  Monitor,
  Laptop,
  ChevronRight,
  Ellipsis,
  EthernetPort,
  Pin,
  Plus,
  Server,
  Terminal,
  Trash2,
} from "@w-code/icons";
import { clientPermissions, standardScopes } from "@w-code/remote/types";
import type { Machine, Route } from "@w-code/remote/types";
import { ActionMenu, ConfirmDialog, type Confirmation } from "../ui/dialogs";
import { MachinePorts } from "../connect/Ports";
import { Switch } from "../ui/Switch";
import type { Adding, Directory } from "./AddEnvironment";

const kinds = { direct: "Remote link", ssh: "SSH", wsl: "WSL", relay: "Relay" };
export const routeName = (route: Route) =>
  kinds[route.kind] + " · " + route.target.replace(/^https?:\/\/|#.*/g, "");
export function SavedEnvironment({
  machine,
  directory,
  add,
  expanded = false,
}: {
  machine: Machine;
  directory: Directory;
  add: (adding: Adding) => void;
  expanded?: boolean;
}) {
  const [open, toggle] = useState(expanded);
  const [permissions, expand] = useState(false);
  const [ports, show] = useState(false);
  const [anchor, menu] = useState<HTMLElement>();
  const [confirm, ask] = useState<Confirmation>();
  const [drag, move] = useState<Route>();
  const { id, label, pinned, connected, disabled, routes = [machine] } = machine;
  const { data, servers, act, busy } = directory;
  const forwarded = data?.forwards.some((item) => item.machine === id);
  const more = `More actions for ${label}`;
  const options = `Routes to ${label}, preferred first`;
  const Icon = machine.icon
    ? { desktop: Monitor, laptop: Laptop, server: Server, cloud: Cloud }[machine.icon]
    : machine.kind === "ssh"
      ? Terminal
      : Server;
  const connectedRoute = machine.activeRoute;
  const scopes =
    machine.scopes ??
    standardScopes.filter((scope) => scope !== "viewAccess" && scope !== "manageAccess");
  const enable = async (value: boolean) => {
    if ((await act({ type: "settings", id, patch: { disabled: !value } })) && value)
      await act({ type: "check", id });
  };
  return (
    <div className="env-saved" aria-busy={busy}>
      <div className="wc-row">
        <div className="wc-machine">
          <Icon />
          <div>
            <strong>
              {pinned && <Pin />}
              {label}
            </strong>
            <div className="env-status">
              <i className={"wc-dot " + (connected ? "online" : "")} />
              {disabled
                ? "Switched off"
                : connected
                  ? "Connected"
                  : machine.checking
                    ? "Connecting…"
                    : "Not connected"}{" "}
              ·
              <button aria-expanded={open} onClick={() => toggle(!open)}>
                {routes.length === 1 ? "Routes" : `${routes.length} routes`}
                <ChevronRight className={open ? "env-rotated" : ""} />
              </button>{" "}
              ·
              <button aria-expanded={permissions} onClick={() => expand(!permissions)}>
                Permissions
                <ChevronRight className={permissions ? "env-rotated" : ""} />
              </button>
            </div>
            {machine.problem && !disabled && <p>{machine.problem}</p>}
          </div>
        </div>
        <div className="wc-actions">
          {!disabled && (
            <button className="wc-action" disabled={busy} onClick={() => act({ type: "open", id })}>
              Open
            </button>
          )}
          <Switch
            label={disabled ? `Switch on ${label}` : `Switch off ${label}`}
            checked={!disabled}
            disabled={busy}
            onChange={enable}
          />
          <button data-tip aria-label={more} disabled={busy} onClick={(e) => menu(e.currentTarget)}>
            <Ellipsis />
          </button>
        </div>
      </div>
      {anchor && (
        <ActionMenu
          label={more}
          anchor={anchor}
          align="end"
          onClose={() => menu(undefined)}
          items={[
            {
              label: pinned ? "Unpin" : "Pin",
              icon: <Pin />,
              action: () => void act({ type: "settings", id, patch: { pinned: !pinned } }),
            },
            { label: open ? "Hide routes" : "Routes", action: () => toggle(!open) },
            { label: "Reconnect", disabled, action: () => void act({ type: "check", id }) },
            {
              label: "Dev servers and ports",
              disabled,
              icon: <EthernetPort />,
              action: async () => {
                if (await act({ type: "servers", id })) show(true);
              },
            },
            { label: "Add route", icon: <Plus />, action: () => add({ route: machine }) },
            {
              label: "Remove from this device…",
              icon: <Trash2 />,
              destructive: true,
              separatorBefore: true,
              action: () =>
                ask({
                  title: `Remove ${label}?`,
                  description:
                    "Its projects and threads stay there. This computer needs a new code to come back.",
                  confirmLabel: "Remove",
                  destructive: true,
                  onConfirm: () => act({ type: "forget", id }),
                }),
            },
          ]}
        />
      )}
      {open && (
        <div className="env-routes">
          <ol aria-label={options}>
            {routes.map((route, i) => {
              const name = routeName(route);
              const reorder = (to: number | null) => act({ type: "route", route, id, to });
              return (
                <li
                  key={name}
                  draggable={!busy}
                  onDragStart={() => move(route)}
                  onDragEnd={() => move(undefined)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (drag) void act({ type: "route", route: drag, id, to: i });
                  }}
                >
                  <span>
                    {name}
                    {connectedRoute?.kind === route.kind && connectedRoute.target === route.target && (
                      <b>In use</b>
                    )}
                  </span>
                  {routes.length > 1 && (
                    <>
                      <button
                        aria-label={`Move ${name} up`}
                        disabled={!i || busy}
                        onClick={() => reorder(i - 1)}
                      >
                        <ArrowUp />
                      </button>
                      <button
                        aria-label={`Move ${name} down`}
                        disabled={i === routes.length - 1 || busy}
                        onClick={() => reorder(i + 1)}
                      >
                        <ArrowDown />
                      </button>
                      <button
                        aria-label={`Remove ${name} route`}
                        disabled={busy}
                        onClick={() =>
                          ask({
                            title: `Remove ${name} route?`,
                            description: "W Code will use the remaining routes to connect.",
                            confirmLabel: "Remove route",
                            destructive: true,
                            onConfirm: () => reorder(null),
                          })
                        }
                      >
                        <Trash2 />
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ol>
          <button disabled={busy} onClick={() => add({ route: machine })}>
            <Plus />
            Add route
          </button>
        </div>
      )}
      {permissions && (
        <div className="env-routes">
          {connected ? (
            scopes.map((scope) => (
              <p key={scope}>
                <strong>{clientPermissions[scope]?.[0] ?? scope}</strong> ·{" "}
                {clientPermissions[scope]?.[1] ?? ""}
              </p>
            ))
          ) : (
            <p>Connect to see this session’s permissions.</p>
          )}
        </div>
      )}
      {(ports || forwarded) && data && (
        <MachinePorts machine={machine} forwards={data.forwards} servers={servers[id]} act={act} />
      )}
      {confirm && <ConfirmDialog dialog={confirm} close={() => ask(undefined)} />}
    </div>
  );
}
