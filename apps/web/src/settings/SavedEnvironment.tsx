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
import { t } from "../i18n";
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
  const more = t("More actions for {name}", { name: label });
  const options = t("Routes to {name}, preferred first", { name: label });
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
                ? t("Switched off")
                : connected
                  ? t("Connected")
                  : machine.checking
                    ? t("Connecting…")
                    : t("Not connected")}{" "}
              ·
              <button aria-expanded={open} onClick={() => toggle(!open)}>
                {routes.length === 1 ? t("Routes") : t("{count} routes", { count: routes.length })}
                <ChevronRight className={open ? "env-rotated" : ""} />
              </button>{" "}
              ·
              <button aria-expanded={permissions} onClick={() => expand(!permissions)}>
                {t("Permissions")}
                <ChevronRight className={permissions ? "env-rotated" : ""} />
              </button>
            </div>
            {machine.problem && !disabled && <p>{machine.problem}</p>}
          </div>
        </div>
        <div className="wc-actions">
          {!disabled && (
            <button className="wc-action" disabled={busy} onClick={() => act({ type: "open", id })}>
              {t("Open")}
            </button>
          )}
          <Switch
            label={
              disabled ? t("Switch on {name}", { name: label }) : t("Switch off {name}", { name: label })
            }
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
              label: pinned ? t("Unpin") : t("Pin"),
              icon: <Pin />,
              action: () => void act({ type: "settings", id, patch: { pinned: !pinned } }),
            },
            { label: open ? t("Hide routes") : t("Routes"), action: () => toggle(!open) },
            { label: t("Reconnect"), disabled: disabled, action: () => void act({ type: "check", id }) },
            {
              label: t("Dev servers and ports"),
              disabled,
              icon: <EthernetPort />,
              action: async () => {
                if (await act({ type: "servers", id })) show(true);
              },
            },
            { label: t("Add route"), icon: <Plus />, action: () => add({ route: machine }) },
            {
              label: t("Remove from this device…"),
              icon: <Trash2 />,
              destructive: true,
              separatorBefore: true,
              action: () =>
                ask({
                  title: t("Remove {name}?", { name: label }),
                  description: t(
                    "Its projects and threads stay there. This computer needs a new code to come back.",
                  ),
                  confirmLabel: t("Remove"),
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
                      <b>{t("In use")}</b>
                    )}
                  </span>
                  {routes.length > 1 && (
                    <>
                      <button
                        aria-label={t("Move {name} up", { name })}
                        disabled={!i || busy}
                        onClick={() => reorder(i - 1)}
                      >
                        <ArrowUp />
                      </button>
                      <button
                        aria-label={t("Move {name} down", { name })}
                        disabled={i === routes.length - 1 || busy}
                        onClick={() => reorder(i + 1)}
                      >
                        <ArrowDown />
                      </button>
                      <button
                        aria-label={t("Remove {name} route", { name })}
                        disabled={busy}
                        onClick={() =>
                          ask({
                            title: t("Remove {name} route?", { name }),
                            description: t("W Code will use the remaining routes to connect."),
                            confirmLabel: t("Remove route"),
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
            {t("Add route")}
          </button>
        </div>
      )}
      {permissions && (
        <div className="env-routes">
          {connected ? (
            scopes.map((scope) => (
              <p key={scope}>
                <strong>{t(clientPermissions[scope]?.[0] ?? scope)}</strong> ·{" "}
                {t(clientPermissions[scope]?.[1] ?? "")}
              </p>
            ))
          ) : (
            <p>{t("Connect to see this session’s permissions.")}</p>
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
