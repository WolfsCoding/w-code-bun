import { Select } from "../ui/Select";
// Adapted from T3 Code's ConnectionsSettings, LoadBalancingSettings and PullRequestRoutingSettings.
import { Fragment, useEffect, useState } from "react";
import { ChevronRight, Cloud, Monitor, Plus, Server } from "@w-code/icons";
import type { Info } from "@w-code/contracts";
import type { ConnectAction, ConnectSnapshot, Machine as Node } from "@w-code/connect/types";
import type { Machine, MachinePreferences } from "@w-code/remote/types";
import { call } from "../app/api";
import { EnvironmentMap } from "../connect/EnvironmentMap";
import { MachineRow, Row as ConnectionRow } from "../connect/Connections";
import { LinkedThreads } from "../connect/LinkedThreads";
import { useMachines } from "../connect/Machines";
import { Switch } from "../ui/Switch";
import { Segments } from "../ui/Segments";
import { ConfirmDialog } from "../ui/dialogs";
import { t } from "../i18n";
import { canLinkFrom, PeerLinks } from "./PeerLinks";
import { Group, Row } from "./Controls";
import { accessLabels, AddEnvironmentDialog, type Adding, type Directory } from "./AddEnvironment";
import { SavedEnvironment, routeName } from "./SavedEnvironment";
import "../connect/connect.css";
import "./environments.css";

function LocalEnvironment({ enabled }: { enabled: boolean }) {
  const [confirm, ask] = useState(false);
  return (
    <Group title={t("This app")}>
      <Row
        id="local"
        title={t("Local environment")}
        description={
          enabled
            ? t("Run agents on this computer. Turn off to use W Code only with remote environments.")
            : t("Turned off. Agents only run in remote environments.")
        }
      >
        <Switch label={t("Local environment")} checked={enabled} onChange={() => ask(true)} />
      </Row>
      {confirm && (
        <ConfirmDialog
          close={() => ask(false)}
          dialog={{
            title: enabled ? t("Turn off local environment?") : t("Turn on local environment?"),
            description: enabled
              ? t(
                  "W Code will restart without running a server on this computer. Any agents and terminals running here will stop, and other devices will no longer be able to connect to this computer. Your projects, history, and remote environments are unaffected.",
                )
              : t("W Code will restart and start running a server on this computer again."),
            destructive: enabled,
            confirmLabel: enabled ? t("Restart and turn off") : t("Restart and turn on"),
            onConfirm: () => call("localEnvironment", !enabled),
          }}
        />
      )}
    </Group>
  );
}

const weights = { 100: "Prefer", 50: "Normal", 25: "Less often", 0: "Manual only" };
const permissions = { off: "Off", read: "Read PRs", "read-write": "Read and act" };
function Routing({
  directory,
  local,
  target,
  balance = false,
}: {
  directory: Directory;
  local?: string;
  target?: string;
  balance?: boolean;
}) {
  const id = balance ? "load-balancing" : "pull-request-routing";
  const [open, toggle] = useState(target === id);
  const { act, busy, data } = directory;
  const rows: (MachinePreferences & { id: string; label: string; detail: string })[] = [
    ...(local ? [{ ...data?.local, id: "", label: local, detail: t("Local") }] : []),
    ...(data?.machines.filter((m) => !m.disabled).map((m) => ({ ...m, detail: routeName(m) })) ?? []),
  ].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  if (rows.length < 2) return null;
  const enabled = !!data?.balance;
  const summary = rows
    .map((m) => {
      if (balance)
        return m.weight === undefined || m.weight === 50
          ? ""
          : m.label + " " + t(weights[m.weight]).toLowerCase();
      return !m.pulls || m.pulls === "off" ? "" : m.label + " " + t(permissions[m.pulls]).toLowerCase();
    })
    .filter(Boolean)
    .join(" · ");
  return (
    <section id={"pref-" + id} tabIndex={-1} className="wc-rows env-fold">
      <div className="wc-row">
        <button aria-expanded={open} onClick={() => toggle(!open)}>
          <ChevronRight className={open ? "env-rotated" : ""} />
          <strong>{balance ? t("Load balancing") : t("Pull request sharing")}</strong>
          <small>{balance && enabled ? summary : balance ? t("Off") : summary || t("Off")}</small>
        </button>
        {balance && (
          <Switch
            label={t("Automatically balance load")}
            checked={enabled}
            disabled={busy}
            onChange={async (enabled) => {
              if (await act({ type: "balance", enabled }))
                window.dispatchEvent(new CustomEvent("balance-environments", { detail: enabled }));
            }}
          />
        )}
      </div>
      {open && (
        <>
          <p className="wc-hint">
            {balance
              ? t(
                  "New threads in shared projects start on the machine with the most free CPU and memory, weighted by each machine's preference.",
                )
              : t(
                  "Machines you trust here can read PR data through each other's source control access. Enable both machines. Read and act may use broader permissions than the machine that owns them. This applies only to this device.",
                )}
          </p>
          {rows.map((m) => (
            <div key={m.id} className="wc-row">
              <div className="wc-machine">
                {m.id ? <Server /> : <Monitor />}
                <div>
                  <strong>{m.label}</strong>
                  <p>{m.detail}</p>
                </div>
              </div>
              <Select
                disabled={busy || (balance && !enabled)}
                label={m.label + (balance ? " load preference" : " pull request routing")}
                value={balance ? String(m.weight ?? 50) : (m.pulls ?? "off")}
                onChange={(value) => {
                  const patch = balance
                    ? { weight: Number(value) as MachinePreferences["weight"] }
                    : { pulls: value as MachinePreferences["pulls"] };
                  void act({ type: "settings", id: m.id, patch });
                }}
                options={(balance ? Object.entries(weights).reverse() : Object.entries(permissions)).map(
                  ([key, title]) => [key, t(title)] as const,
                )}
              />
            </div>
          ))}
        </>
      )}
    </section>
  );
}

const empty: ConnectSnapshot = {
  label: "This computer",
  activity: 0,
  machines: [],
  account: { phase: "signedOut" },
  visible: false,
  clients: [],
  nearby: [],
  routes: [],
  desktop: false,
};
type Props = {
  info: Pick<Info, "desktop" | "connectAvailable" | "remote" | "canRestartLocal">;
  target?: string;
  access?: () => void;
  remoteOnly?: boolean;
};
export function EnvironmentsPage({ info, target, access, remoteOnly = false }: Props) {
  const [query] = useState(() => matchMedia("(min-width:768px)"));
  const [wide, resize] = useState(query.matches);
  const [view, pick] = useState<"map" | "list">(remoteOnly ? "list" : "map");
  const [forget, remove] = useState<Machine>();
  const [adding, dialog] = useState<Adding>();
  const [snapshot, snapshotOf] = useState(empty);
  const [error, fail] = useState("");
  const [tick, refresh] = useState(0);
  const available = remoteOnly || (!!info.remote && !info.remote.device);
  const directory = useMachines(info.desktop, tick, available);
  const { data, act, busy } = directory;
  const saved = data?.machines ?? [];
  const local = remoteOnly ? undefined : (data?.localLabel ?? info.remote?.host ?? snapshot.label);
  const map = wide && view === "map" && (!remoteOnly || saved.length > 0);
  const add = (what: Adding) => {
    directory.clear();
    dialog(what);
  };
  async function run(action: ConnectAction) {
    try {
      snapshotOf(await call("connect", action));
      fail("");
      return true;
    } catch (cause) {
      fail((cause as Error).message);
      return false;
    }
  }
  useEffect(() => {
    const change = () => resize(query.matches);
    query.addEventListener("change", change);
    const update = () => {
      if (!document.hidden) refresh((n) => n + 1);
    };
    const timer = setInterval(update, 5000);
    window.addEventListener("focus", update);
    return () => {
      query.removeEventListener("change", change);
      clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, []);
  useEffect(() => {
    if (info.connectAvailable) void run({ type: tick % 6 ? "snapshot" : "refresh" });
  }, [tick]);
  useEffect(() => {
    if (data && target) document.getElementById("pref-" + target)?.scrollIntoView({ block: "center" });
  }, [!!data, target]);
  const sources = remoteOnly ? [] : saved.filter(canLinkFrom);
  const linked = saved.filter((m) => m.link && m.link !== "off");
  const links = snapshot.machines.filter((m) => m.kind === "window");
  const runtimes = snapshot.machines.filter((m) => m.kind === "runtime");
  const account = snapshot.account;
  const cloud =
    account.phase === "ready"
      ? account.registrations.filter(
          (entry) => !saved.some((m) => m.label === entry.label) && entry.label !== local,
        )
      : [];
  const nodes: Node[] = [
    ...saved.map((m): Node => ({
      id: "machine:" + m.id,
      kind: "runtime",
      route: routeName(m),
      label: m.label,
      pinned: !!m.pinned,
      status: m.disabled ? "paused" : m.connected ? "online" : "offline",
    })),
    ...snapshot.machines,
    ...cloud.map((m, i): Node => ({
      id: "cloud:" + i,
      kind: "runtime",
      label: m.label,
      pinned: false,
      status: "unchecked",
      route: "W Connect",
    })),
  ].sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const row = (node: Node) => {
    const machine = saved.find((m) => "machine:" + m.id === node.id);
    if (machine)
      return <SavedEnvironment key={node.id} {...{ machine, directory, add }} expanded={map} />;
    if (node.id.startsWith("cloud:"))
      return (
        <ConnectionRow
          key={node.id}
          title={
            <>
              <Cloud />
              {node.label}
            </>
          }
          detail={t("W Connect · Not added")}
        >
          <button className="wc-action" onClick={() => add({ label: node.label })}>
            {t("Add environment")}
          </button>
        </ConnectionRow>
      );
    return <MachineRow key={node.id} m={node} run={run} />;
  };
  const listed = nodes.filter((m) => m.kind !== "window");
  const linkRow = (m: Machine) => (
    <Fragment key={m.id}>
      <ConnectionRow
        title={m.label}
        detail={
          t(accessLabels[m.link as keyof typeof accessLabels]) +
          " · " +
          (m.connected ? t("Reachable") : t("Not connected"))
        }
      >
        <button className="wc-danger" disabled={busy} onClick={() => remove(m)}>
          {t("Forget")}
        </button>
      </ConnectionRow>
      {!m.disabled && <LinkedThreads machine={m} />}
    </Fragment>
  );
  const addLink = (ids: string[] = []) => add({ link: ids.map((id) => id.slice(8)) });
  return (
    <>
      {info.canRestartLocal && <LocalEnvironment enabled={!remoteOnly} />}
      <div className="wc-connect env-page">
        <section id="pref-remote-environments" tabIndex={-1}>
          <h2>
            {t("Environments")}
            {wide && (!remoteOnly || saved.length > 0) && (
              <Segments
                label={t("Show environments as")}
                value={view}
                options={[
                  ["map", t("Map")],
                  ["list", t("List")],
                ]}
                onChange={pick}
              />
            )}
            {available && (
              <button className="wc-add" onClick={() => add({})}>
                <Plus />
                {t("Add environment")}
              </button>
            )}
          </h2>
          {!adding && directory.notes}
          {error && <p role="alert">{error}</p>}
          <div className="wc-rows">
            {map ? (
              <EnvironmentMap
                icons={{
                  local: data?.local?.icon ?? "desktop",
                  ...Object.fromEntries(saved.map((m) => ["machine:" + m.id, m.icon])),
                  ...Object.fromEntries(cloud.map((_, i) => ["cloud:" + i, "cloud" as const])),
                }}
                data={{ ...snapshot, desktop: info.desktop, label: local ?? "", machines: nodes }}
                details={(m) => (
                  <>
                    {row(m)}
                    {sources
                      .filter((item) => "machine:" + item.id === m.id)
                      .map((source) => (
                        <PeerLinks key={source.id} source={source} localId={data?.localId} />
                      ))}
                    {!remoteOnly && linked.filter((item) => "machine:" + item.id === m.id).map(linkRow)}
                  </>
                )}
                access={access}
                link={available && local ? addLink : undefined}
                linkable={saved.filter((m) => !m.disabled).map((m) => "machine:" + m.id)}
                linked={linked.map((m) => "machine:" + m.id)}
                hideLocal={remoteOnly}
              />
            ) : listed.length ? (
              listed.map((m, i) => (
                <Fragment key={m.id}>
                  {listed[0].pinned && (!i || (!m.pinned && listed[i - 1].pinned)) && (
                    <p className="wc-hint env-divider">
                      {m.pinned ? t("Pinned") : t("Other environments")}
                    </p>
                  )}
                  {row(m)}
                </Fragment>
              ))
            ) : (
              <ConnectionRow
                title={t("No saved remote environments")}
                detail={
                  available
                    ? t("Add an environment to use projects, threads and agents on another machine.")
                    : t("Manage environments in the W Code window on this computer.")
                }
              />
            )}
          </div>
        </section>
        {!map && local && available && (
          <section id="pref-linked-environments" tabIndex={-1}>
            <h2>
              {t("Linked environments")}
              {sources.length > 0 && " · " + local}
              <button className="wc-add" onClick={() => addLink()}>
                <Plus />
                {t("Link an environment")}
              </button>
            </h2>
            <div className="wc-rows">
              {linked.map(linkRow)}
              {links.map(row)}
              {!links.length && !linked.length && (
                <ConnectionRow
                  title={t("No linked environments")}
                  detail={t(
                    "Link another machine running W Code, such as a VPS, so agents here can launch and drive threads there.",
                  )}
                />
              )}
              {snapshot.nearby.map((w) => (
                <ConnectionRow
                  key={w.id}
                  title={w.label}
                  detail={t("Request read-only access to the active job count.")}
                >
                  <button className="wc-action" onClick={() => run({ type: "request", id: w.id })}>
                    {t("Request access")}
                  </button>
                </ConnectionRow>
              ))}
            </div>
          </section>
        )}
        {!map &&
          sources.map((source) => <PeerLinks key={source.id} source={source} localId={data?.localId} />)}
        {forget && (
          <ConfirmDialog
            close={() => remove(undefined)}
            dialog={{
              title: t("Forget {name}?", { name: forget.label }),
              description: t(
                "Agents here will lose access through this link. The saved environment and its routes will remain.",
              ),
              confirmLabel: t("Forget"),
              destructive: true,
              onConfirm: () => act({ type: "settings", id: forget.id, patch: { link: "off" } }),
            }}
          />
        )}
        {snapshot.routes
          .filter((id) => !runtimes.some((m) => m.route === id))
          .map((id) => (
            <ConnectionRow key={id} title={id} detail={t("Public runtime status only")}>
              <button className="wc-action" onClick={() => run({ type: "add", id })}>
                {t("Add")}
              </button>
            </ConnectionRow>
          ))}
        {!remoteOnly && (
          <>
            <Routing {...{ directory, local, target }} balance />
            <Routing {...{ directory, local, target }} />
          </>
        )}
        {adding && (
          <AddEnvironmentDialog
            {...{ directory, adding }}
            desktop={info.desktop}
            close={() => {
              directory.clear();
              dialog(undefined);
            }}
          />
        )}
      </div>
    </>
  );
}

export function RemotePicker() {
  return (
    <div className="workbench" data-theme="midnight">
      <main className="pref-modal env-picker scroll">
        <div className="pref-page">
          <EnvironmentsPage info={{ desktop: true, canRestartLocal: true }} remoteOnly />
        </div>
      </main>
    </div>
  );
}
