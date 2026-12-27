import { useEffect, useState } from "react";
import { Bot, Globe, Laptop, Link, Monitor, Plug, Plus, Smartphone } from "@w-code/icons";
import type { PairingCode, PairingLink, ClientScope } from "@w-code/remote/types";
import { call } from "../app/api";
import { Button } from "../ui/Button";
import { ActionMenu, ConfirmDialog, type Confirmation } from "../ui/dialogs";
import { Group, Row } from "./Controls";
import { AccessDialog, Countdown, CreateLink, LinkDetails, Scopes } from "./Pairing";
import {
  canManage,
  grants,
  legacyScopes,
  requestAccess,
  type Environment,
  type Sharing,
} from "./useSharing";

type Client = {
  key: string;
  name: string;
  icon: typeof Monitor;
  env: Environment;
  detail?: string;
  state?: string;
  online?: boolean;
  created?: number;
  seen?: number;
  scopes?: ClientScope[];
  link?: PairingLink;
  revoke?: () => Promise<unknown>;
  request?: boolean;
};
const date = (time: number) => new Date(time).toLocaleString("en-US");
const deviceIcons = { machine: Laptop, app: Smartphone, browser: Globe };
function clients(env: Environment, sharing: Sharing): Client[] {
  const { access: data, id } = env;
  const rows: Client[] = [];
  const request = (action: Parameters<typeof requestAccess>[1]) =>
    requestAccess(id, action, sharing.paired);
  if (data) {
    if (!data.current)
      rows.push({
        env,
        key: "home",
        name: "W Code",
        detail: "This device",
        online: true,
        icon: Monitor,
        scopes: grants(data),
      });
    for (const device of data.requests ?? [])
      rows.push({
        env,
        key: "request:" + device.id,
        name: device.name,
        icon: deviceIcons[device.kind],
        state: "Waiting for approval",
        request: true,
      });
    for (const device of data.devices) {
      const current = device.id === data.current;
      rows.push({
        env,
        key: "device:" + device.id,
        name: device.name,
        icon: deviceIcons[device.kind],
        detail: current ? "This device" : undefined,
        online: current || device.online,
        created: device.created,
        seen: device.seen,
        scopes: device.scopes ?? legacyScopes,
        revoke:
          !current && canManage(env) ? () => request({ type: "revoke", id: device.id }) : undefined,
      });
    }
    for (const link of data.pairingLinks ?? [])
      rows.push({
        env,
        key: "link:" + link.id,
        name: link.label || "Pairing link",
        icon: Link,
        link,
        revoke: canManage(env) ? () => request({ type: "revokeLink", id: link.id }) : undefined,
      });
  }
  if (!id) {
    for (const guest of sharing.data?.guests?.links ?? [])
      rows.push({
        env,
        key: "guest:" + guest.id,
        name: guest.title,
        icon: Globe,
        detail: guest.messages ? "Guest · Can propose messages" : "Guest · View only",
        state: guest.joined ? "Joined" : "Not opened",
        created: guest.created,
        revoke: () => call("guests", { type: "stop", id: guest.id }),
      });
    for (const client of sharing.data?.connect?.clients ?? [])
      rows.push({
        env,
        key: "window:" + client.id,
        name: client.label,
        icon: Monitor,
        request: !client.approved,
        state: client.approved ? undefined : "Waiting for approval",
        online: client.approved,
        detail: "Active job count",
        revoke: client.approved ? () => call("connect", { type: "revoke", id: client.id }) : undefined,
      });
    for (const agent of sharing.data?.outside?.agents ?? [])
      rows.push({
        env,
        key: "mcp:" + agent.id,
        name: agent.name,
        icon: Bot,
        detail: "MCP · " + agent.access,
        created: agent.created,
        seen: agent.seen,
        revoke: () => call("outsideAgents", { type: "revoke", id: agent.id }),
      });
  }
  return rows;
}

export function AccessClients({
  environments,
  sharing,
  openMcp,
  select,
}: {
  environments: Environment[];
  sharing: Sharing;
  openMcp: () => void;
  select: (id: string) => void;
}) {
  const [dialog, show] = useState<{ create: string } | { key: string; name: string }>();
  const [anchor, menu] = useState<HTMLElement>();
  const [confirm, ask] = useState<Confirmation>();
  const [credentials, store] = useState<Record<string, PairingCode>>({});
  const clientsByHost = environments.flatMap((env) => clients(env, sharing));
  const current = clientsByHost.filter((row) => row.detail === "This device");
  const rows = clientsByHost.filter((row) => row.detail !== "This device" || row === current[0]);
  const single = environments.length === 1;
  const keyOf = (row: Client) => (row === current[0] ? "current" : row.env.id + ":" + row.key);
  const selected = dialog && "key" in dialog ? rows.find((row) => keyOf(row) === dialog.key) : undefined;
  const details = selected ? (selected === current[0] ? current : [selected]) : [];
  const linkable = environments.filter(canManage);
  const target =
    dialog && "create" in dialog ? linkable.find((env) => env.id === dialog.create) : undefined;
  const others = rows.filter((row) => !row.link && row.revoke);
  const close = () => {
    sharing.clear();
    show(undefined);
  };
  function revoke(list: Client[], all = false) {
    ask({
      title: all ? "Sign out all other clients?" : "Revoke " + list[0].name + "?",
      description: all
        ? "These clients will need to pair or request access again. This device stays signed in."
        : "This session will end immediately. The client will need to pair or request access again.",
      confirmLabel: all ? "Sign out all other clients" : "Revoke",
      destructive: true,
      initialFocus: "cancel",
      onConfirm: async () => {
        // Only revoke the sessions named when the user opened the confirmation.
        const ok = await sharing.run(async () => {
          const results = await Promise.allSettled(list.map((row) => row.revoke!()));
          const failed = results.flatMap((result, i) =>
            result.status === "rejected" ? [list[i].name] : [],
          );
          if (failed.length) throw Error("Could not revoke " + failed.join(", ") + ".");
        });
        if (ok) close();
      },
    });
  }
  const groups = [
    { title: "Devices", items: rows.filter((row) => !row.link && row.icon !== Bot) },
    { title: "Other clients", items: rows.filter((row) => row.icon === Bot) },
    { title: "Pairing links", items: rows.filter((row) => row.link) },
  ].filter((group) => group.items.length);
  const pending = environments.some((env) => !env.id)
    ? sharing.data?.connect?.clients.filter((c) => !c.approved)
    : undefined;
  const requests = environments.flatMap((env) =>
    (env.access?.requests ?? []).map((device) => ({ env, device })),
  );
  const approving =
    dialog &&
    "key" in dialog &&
    requests.some(({ env, device }) => dialog.key === env.id + ":link:" + device.linkId);
  useEffect(() => {
    if (!approving) return;
    show(undefined);
    document.getElementById("pref-connect-devices")?.scrollIntoView({ block: "center" });
  }, [approving]);
  function open(row: Client) {
    if (row.request) {
      select(row.env.id);
      requestAnimationFrame(() =>
        document.getElementById("pref-connect-devices")?.scrollIntoView({ block: "center" }),
      );
    } else show({ key: keyOf(row), name: row.name });
  }
  return (
    <>
      <div id="pref-all-clients" tabIndex={-1}>
        <Group
          title="Clients"
          description="Every device and browser that can connect, and when each environment last saw it."
          action={
            <div className="access-actions">
              {single && !environments[0].id && sharing.data?.outside && (
                <Button size="xs" variant="outline" onClick={openMcp}>
                  <Plug />
                  Use in another app (MCP)
                </Button>
              )}
              {!!others.length && (
                <Button size="xs" variant="danger" onClick={() => revoke(others, true)}>
                  Sign out all other clients
                </Button>
              )}
              {!!linkable.length && (
                <Button
                  size="xs"
                  onClick={(e) => (single ? show({ create: linkable[0].id }) : menu(e.currentTarget))}
                >
                  <Plus />
                  Create link
                </Button>
              )}
              {anchor && (
                <ActionMenu
                  label="Create link"
                  anchor={anchor}
                  align="end"
                  onClose={() => menu(undefined)}
                  items={linkable.map((env) => [env.label, () => show({ create: env.id })])}
                />
              )}
            </div>
          }
        >
          {!rows.length ? (
            <p className="access-note">No authorized clients.</p>
          ) : (
            <div className="access-table scroll">
              <table aria-label="Clients">
                <thead>
                  <tr>
                    <th scope="col">Client</th>
                    {environments.map((env) => (
                      <th key={env.id} scope="col">
                        <Monitor />
                        {env.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                {groups.map(({ title, items }) => (
                  <tbody key={title}>
                    {groups.length > 1 && (
                      <tr>
                        <th scope="rowgroup" colSpan={1 + environments.length}>
                          {title}
                        </th>
                      </tr>
                    )}
                    {items.map((row) => (
                      <tr key={keyOf(row)} onClick={() => open(row)}>
                        <td>
                          <button
                            aria-haspopup={row.request ? undefined : "dialog"}
                            onClick={(e) => {
                              e.stopPropagation();
                              open(row);
                            }}
                          >
                            <row.icon />
                            <span className="clip">
                              {row.name}
                              {row.detail && <small>{row.detail}</small>}
                            </span>
                          </button>
                        </td>
                        {environments.map((env) => (
                          <td key={env.id}>
                            {env !== row.env &&
                            !(row === current[0] && current.some((item) => item.env === env)) ? (
                              "–"
                            ) : row.link ? (
                              <Countdown expires={row.link.expires} />
                            ) : row.online ? (
                              <span className="access-live">Now</span>
                            ) : (
                              (row.state ?? (row.seen && date(row.seen)))
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                ))}
              </table>
            </div>
          )}
        </Group>
      </div>
      {(!!pending?.length || !!requests.length) && (
        <div id="pref-connect-devices">
          <Group title="Device requests">
            {requests.map(({ env, device }) => (
              <Row
                key={device.id}
                id={device.id}
                title={device.name}
                description={
                  "Approve only if the pairing code for " +
                  env.label +
                  " ends in " +
                  device.confirmation +
                  "."
                }
              >
                {canManage(env) && (
                  <>
                    <Button
                      variant="outline"
                      onClick={() =>
                        sharing.run(() =>
                          requestAccess(env.id, { type: "deny", id: device.id }, sharing.paired),
                        )
                      }
                    >
                      Deny
                    </Button>
                    <Button
                      onClick={() =>
                        sharing.run(() =>
                          requestAccess(env.id, { type: "approve", id: device.id }, sharing.paired),
                        )
                      }
                    >
                      Approve
                    </Button>
                  </>
                )}
              </Row>
            ))}
            {pending?.map((client) => (
              <Row
                key={client.id}
                id={client.id}
                title={client.label}
                description={"Approve only if both windows show " + client.confirmation + "."}
              >
                <Button
                  variant="outline"
                  onClick={() => sharing.run(() => call("connect", { type: "deny", id: client.id }))}
                >
                  Deny
                </Button>
                <Button
                  onClick={() => sharing.run(() => call("connect", { type: "approve", id: client.id }))}
                >
                  Approve
                </Button>
              </Row>
            ))}
          </Group>
        </div>
      )}
      {target && (
        <CreateLink
          env={target}
          sharing={sharing}
          close={close}
          created={(code) => {
            store((previous) => ({ ...previous, [target.id + ":" + code.id]: code }));
            show({ key: target.id + ":link:" + code.id, name: "Pairing link" });
          }}
        />
      )}
      {dialog && "key" in dialog && (
        <AccessDialog
          title={dialog.name === "Pairing link" || selected?.link ? "Pairing link" : dialog.name}
          description={
            selected?.link ? selected.env.label : "What each environment says about this client"
          }
          close={close}
          sharing={sharing}
        >
          {!selected ? (
            <p>
              {dialog.key.includes(":link:")
                ? "This pairing link has been used, revoked, or has expired."
                : "This client isn't listed by any connected environment."}
            </p>
          ) : selected.link ? (
            <LinkDetails
              env={selected.env}
              link={selected.link}
              code={credentials[selected.env.id + ":" + selected.link.id]}
              revoke={
                selected.revoke
                  ? async () => {
                      if (await sharing.run(selected.revoke!)) close();
                    }
                  : undefined
              }
            />
          ) : (
            details.map((item) => (
              <div key={item.env.id} className="access-line">
                <div>
                  <h3>
                    <Monitor />
                    {item.env.label}
                  </h3>
                  <p>
                    {[
                      item.detail,
                      item.created && "Paired " + date(item.created),
                      item.seen && "Last used " + date(item.seen),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {item.scopes && <Scopes scopes={item.scopes} />}
                </div>
                {item.revoke && (
                  <Button variant="danger" onClick={() => revoke([item])}>
                    Revoke
                  </Button>
                )}
              </div>
            ))
          )}
        </AccessDialog>
      )}
      {confirm && <ConfirmDialog dialog={confirm} close={() => ask(undefined)} />}
    </>
  );
}
