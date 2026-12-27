// Adapted from T3 Code's DeviceIntegrationControls, DeviceSourcesSettings and DeviceToolVersions.
import { useEffect, useRef, useState } from "react";
import { ChevronDown, EllipsisVertical, LoaderCircle, Plus } from "@w-code/icons";
import type {
  CloudSource,
  DeviceMachine,
  DeviceState,
  DeviceToolKind,
  DeviceVersions,
} from "@w-code/devices";
import { maxDeviceMachines } from "@w-code/devices";
import { isDecided } from "@w-code/policy";
import { resolvePreferences } from "@w-code/preferences";
import { applyTo, matches, request, type Environment } from "./deviceRequests";
import { t } from "../i18n";
import { ManagedBy } from "../policy/Managed";
import { Button } from "../ui/Button";
import { ActionMenu, Popover, type MenuItem } from "../ui/dialogs";
import { Switch } from "../ui/Switch";
import { Group, Row, type ControlProps } from "./Controls";
import { pages } from "./catalog";
import { DeviceEditor, type Editing } from "./DeviceEditor";
import "./deviceSettings.css";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const toolTitle = (tool: DeviceToolKind) => (tool === "hub" ? t("Device hub") : t("Agent device"));
// Disabled action buttons can drop focus back to the settings dialog mid-check.
function useDismiss(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const dismiss = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.stopPropagation();
      e.preventDefault();
      close();
    };
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [open, close]);
}
type Props = ControlProps & { members: Environment[] };

export function DeviceSettings({ controller, scope, members }: Props) {
  const primary = members[0],
    state = primary.state;
  const [writing, write] = useState(false);
  async function toggle(hub: boolean, value: boolean, reset = false) {
    write(true);
    report("");
    try {
      await applyTo(members, (member) =>
        member.write(
          hub
            ? {
                devices: value,
                ...(!value && !member.locked.includes("agentDevices") && { agentDevices: false }),
              }
            : { agentDevices: value },
          reset,
        ),
      );
    } catch (error) {
      report(message(error));
    } finally {
      write(false);
    }
  }
  const { policy } = controller.stored;
  const project = scope === "project";
  const [detail, show] = useState<{ anchor: HTMLElement; tool: DeviceToolKind }>();
  useDismiss(!!detail, () => show(undefined));
  const [versions, setVersions] = useState<DeviceVersions>();
  const [busy, setBusy] = useState<"check" | DeviceToolKind>();
  const [problem, report] = useState("");
  const enabled = members.every((m) => m.settings.devices);
  const anyEnabled = members.some((m) => m.settings.devices);
  async function check(tool?: DeviceToolKind) {
    setBusy(tool ?? "check");
    report("");
    try {
      setVersions(
        await (tool
          ? request(primary.id, "deviceVersions", tool)
          : request(primary.id, "deviceVersions")),
      );
    } catch (error) {
      report(message(error));
    } finally {
      setBusy(undefined);
    }
  }
  useEffect(() => {
    void check();
  }, []);
  useEffect(() => {
    for (const member of members)
      if (!member.readOnly && member.settings.devices && member.state?.enabled && !member.state.listed)
        void request(member.id, "refreshDevices").catch((error) => report(message(error)));
  }, [members.map((m) => m.id + ":" + m.state?.enabled + ":" + m.settings.devices).join()]);
  const tools = state?.tools ?? versions;
  const selected = detail && tools?.[detail.tool];
  const mixed =
    members.some((m) => m.access !== primary.access) ||
    (project &&
      !primary.id &&
      controller.members.some(
        (id) => resolvePreferences(controller.storedOf(id)).agentDevices !== primary.access,
      ));
  const override = project && members.some((m) => m.override);
  const updating = state?.updating ?? state?.startingTool;
  return (
    <>
      <Group title={t("Devices")}>
        {pages.Devices![0].fields.map((field) => {
          const hub = field.id === "devices";
          const tool = hub ? "hub" : "agent";
          const version = tools?.[tool];
          const shown =
            version?.runningVersion ??
            (version?.installedVersions.includes(version.requiredVersion)
              ? version.requiredVersion
              : version?.installedVersions.at(-1));
          const locked = members.some(
            (m) => m.readOnly || m.locked.includes(hub ? "devices" : "agentDevices"),
          );
          const label = shown ? "v" + shown : version ? t("Not installed") : t("Version unknown");
          const disabled = locked || writing || !!updating || (hub ? project : !project && !anyEnabled);
          return (
            <Row
              key={field.id}
              id={field.id}
              title={t(field.title)}
              unavailable={
                hub && project
                  ? t("Environment-wide setting. Select All projects to change it.")
                  : undefined
              }
              reset={!hub && override && !locked ? () => void toggle(false, false, true) : undefined}
              description={
                <>
                  {t(field.description)}{" "}
                  <button
                    className="device-version"
                    aria-label={
                      toolTitle(tool) +
                      ": " +
                      (shown ? "version " + shown : label) +
                      ". " +
                      t("Show details")
                    }
                    aria-expanded={detail?.tool === tool}
                    onClick={(e) =>
                      show(detail?.tool === tool ? undefined : { anchor: e.currentTarget, tool })
                    }
                  >
                    {label}
                  </button>
                  {!hub && mixed && " " + t("The checkouts of this project differ here.")}
                  {hub && anyEnabled && !enabled && " " + t("Mixed")}
                  {policy && !primary.id && isDecided(policy, field.id) && <ManagedBy policy={policy} />}
                </>
              }
            >
              {updating === tool && (
                <span role="status">
                  <LoaderCircle className="device-spin" />
                  {state?.updating ? t("Installing…") : t("Starting…")}
                </span>
              )}
              <Switch
                label={hub ? t("Device hub") : t("Agent device access")}
                checked={hub ? enabled : members.every((m) => m.access)}
                disabled={disabled}
                onChange={(value) => void toggle(hub, value)}
              />
            </Row>
          );
        })}
        {(state?.toolError || (!detail && problem)) && (
          <div className="device-update" role="alert">
            <span>{state?.toolError || problem}</span>
            <Button
              variant="outline"
              disabled={!!busy}
              onClick={() => {
                report("");
                void request(primary.id, "refreshDevices", "").catch((error) => report(message(error)));
              }}
            >
              {t("Retry")}
            </Button>
          </div>
        )}
      </Group>
      {detail && (
        <Popover
          label={toolTitle(detail.tool)}
          anchor={detail.anchor}
          align="end"
          className="device-info"
          onClose={() => show(undefined)}
        >
          <h3>{toolTitle(detail.tool)}</h3>
          {selected ? (
            <dl>
              <dt>{t("Running")}</dt>
              <dd>{selected.runningVersion ?? t("Not running")}</dd>
              <dt>{t("Required")}</dt>
              <dd>{selected.requiredVersion}</dd>
              <dt>{t("Installed")}</dt>
              <dd>{selected.installedVersions.join(", ") || t("None")}</dd>
            </dl>
          ) : (
            <p>{t("Versions have not been checked.")}</p>
          )}
          <p>{t("Tools update automatically on this host when needed.")}</p>
          <div className="row">
            {!primary.readOnly &&
              selected &&
              !selected.installedVersions.includes(selected.requiredVersion) && (
                <Button disabled={!!busy || !!updating} onClick={() => void check(detail.tool)}>
                  {busy === detail.tool ? t("Updating…") : t("Update")}
                </Button>
              )}
            <Button variant="outline" disabled={!!busy || !!updating} onClick={() => void check()}>
              {busy === "check" ? t("Checking…") : t("Check versions")}
            </Button>
          </div>
          {problem && <p role="alert">{problem}</p>}
        </Popover>
      )}
      <Sources {...{ controller, scope, members }} />
    </>
  );
}

function description(source: CloudSource) {
  if (source.kind === "expo")
    return t(
      source.maxConcurrentSessions === 1
        ? "Up to {count} session at once, each stopped after {minutes} min or {idle} idle min"
        : "Up to {count} sessions at once, each stopped after {minutes} min or {idle} idle min",
      {
        count: source.maxConcurrentSessions,
        minutes: source.maxSessionMinutes,
        idle: source.idleMinutes,
      },
    );
  return (
    source.gatewayUrl.replace(/^https?:\/\//, "") +
    " · " +
    t(
      source.maxLeases === 1
        ? "Up to {count} device at once, each released after {minutes} min"
        : "Up to {count} devices at once, each released after {minutes} min",
      { count: source.maxLeases, minutes: source.maxLeaseMinutes },
    )
  );
}

type Card = { anchor: HTMLElement; label: string; reason?: string };
function Sources({ controller, scope, members }: Props) {
  const machines = [
    ...new Map(
      members.flatMap((m) => m.settings.deviceMachines).map((machine) => [machine.id, machine]),
    ).values(),
  ];
  const sources: CloudSource[] = [];
  for (const item of members.flatMap((m) => m.sources))
    if (!sources.some((s) => matches(item, s))) sources.push(item);
  const gateway = members.find((m) => m.gatewayUrl)?.gatewayUrl ?? "";
  const [menu, open] = useState<{ anchor: HTMLElement; items: MenuItem[] }>();
  const [editing, edit] = useState<Editing>();
  const [card, show] = useState<Card>();
  useDismiss(!!card, () => show(undefined));
  const delay = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [busy, pending] = useState("");
  const [failure, report] = useState("");
  const [notice, notify] = useState("");
  const project = scope === "project";
  const locked = members.some((m) => m.readOnly || m.locked.includes("deviceMachines"));
  const disabled = project || locked || !!busy;
  useEffect(() => () => clearTimeout(delay.current), []);
  async function perform(id: string, work: () => Promise<unknown>) {
    pending(id);
    report("");
    notify("");
    try {
      await work();
    } catch (error) {
      report(message(error));
    } finally {
      pending("");
    }
  }
  const add: MenuItem[] = [
    {
      label: t("Machine over SSH"),
      disabled: members.some((m) => m.settings.deviceMachines.length >= maxDeviceMachines),
      action: () => edit({ kind: "ssh" }),
    },
    [t("Expo Simulators"), () => edit({ kind: "expo" })],
    [t("Simlock pool"), () => edit({ kind: "simlock" })],
  ];
  const rows = [
    {
      id: "",
      title: t("Local simulators"),
      text: t(
        members.length > 1
          ? "Simulators and emulators installed on each environment's own machine."
          : "Simulators and emulators installed on this environment's machine.",
      ),
      kind: "",
      source: undefined,
    },
    ...machines.map((source) => ({
      id: source.id,
      title: source.name,
      text: source.id.split(":")[0],
      kind: "SSH",
      source,
    })),
    ...sources.map((source) => ({
      id: source.id,
      title: source.name,
      text: description(source),
      kind: source.kind === "expo" ? "Expo" : "Simlock",
      source,
    })),
  ];
  function hide() {
    clearTimeout(delay.current);
    delay.current = setTimeout(() => show(undefined), 100);
  }
  return (
    <>
      <div id="pref-deviceMachines" tabIndex={-1}>
        <Group
          title={t("Device sources")}
          action={
            <Button
              variant="outline"
              disabled={disabled || !!editing}
              aria-haspopup="menu"
              onClick={(e) => open({ anchor: e.currentTarget, items: add })}
            >
              <Plus />
              {t("Add source")}
              <ChevronDown />
            </Button>
          }
        >
          {project && (
            <p className="device-note">
              {t("Environment-wide setting. Select All projects to change it.")}
            </p>
          )}
          {locked && controller.stored.policy && (
            <p className="device-note">
              <ManagedBy policy={controller.stored.policy} />
            </p>
          )}
          {rows.map(({ id, title, text, kind, source }) => {
            const statuses = members
              .filter((m) => m.settings.devices)
              .map((member) => {
                const host =
                  source && "kind" in source ? member.sources.find((s) => matches(source, s))?.id : id;
                const state = member.state;
                const machine = state?.machines.find((item) => item.id === host);
                const problem = id ? machine?.error : state?.localError;
                const missing = host === undefined ? undefined : state?.platforms?.[host];
                const loading = !state?.enabled || (id ? machine && !machine.listed : !state.listed);
                return { member, problem, missing, loading, host };
              });
            const loading = statuses.some((s) => s.loading);
            const known = statuses.filter((s) => s.missing && !s.problem);
            const items: MenuItem[] = [];
            if (source) {
              if (!("kind" in source))
                items.push([
                  t("Test connection"),
                  () =>
                    void perform(id, async () => {
                      await applyTo(members, (m) =>
                        request(m.id, "checkDeviceMachine", id, source.identityFile),
                      );
                      notify(title + ": " + t("Connection checks passed"));
                    }),
                ]);
              items.push({
                label: t("Remove"),
                destructive: true,
                action: () =>
                  void perform(id, async () => {
                    await applyTo(members, async (member) => {
                      if ("kind" in source) {
                        const found = member.sources.find((s) => matches(source, s));
                        if (found)
                          member.update(await request(member.id, "removeDeviceSource", found.id));
                      } else
                        await member.write({
                          deviceMachines: member.settings.deviceMachines.filter((m) => m.id !== id),
                        });
                    });
                  }),
              });
            }
            return (
              <div
                key={id}
                role="group"
                aria-label={title}
                className="device-source"
                tabIndex={-1}
                id={id ? undefined : "pref-localSimulators"}
              >
                <div className="fill">
                  <div className="row">
                    <h3 className="clip">{title}</h3>
                    {kind && <small>{kind}</small>}
                  </div>
                  <p>{text}</p>
                  {statuses.map(
                    ({ problem, member, host }) =>
                      problem && (
                        <p key={member.id} role="alert">
                          {members.length > 1 ? member.label + ": " : ""}
                          {problem}{" "}
                          <button
                            className="device-version"
                            disabled={!!busy || member.readOnly}
                            onClick={() =>
                              void perform(id || "local", () =>
                                request(member.id, "refreshDevices", host),
                              )
                            }
                          >
                            {id ? t("Retry") : t("Refresh")}
                          </button>
                        </p>
                      ),
                  )}
                  {!id &&
                    statuses.map(({ member }) => {
                      const warnings = member.state?.listingWarnings?.filter(
                        (w) =>
                          !member.state?.missing.some(
                            (m) => w.startsWith("[" + m.platform) && !m.reason.includes("incomplete"),
                          ),
                      );
                      return warnings?.length ? (
                        <details key={member.id}>
                          <summary>
                            {t("Device list may be incomplete")} · {t("Details")}
                          </summary>
                          <p>{warnings.join(" ")}</p>
                        </details>
                      ) : null;
                    })}
                </div>
                {loading || busy === (id || "local") ? (
                  <span role="status">
                    <LoaderCircle className="device-spin" />
                    {busy && id ? t("Testing connection") : t("Starting")}
                  </span>
                ) : (
                  known.length > 0 && (
                    <div className="row">
                      {(["ios", "android"] as const).map((platform) => {
                        const why = (s: (typeof known)[number]) =>
                          s.missing?.find((item) => item.platform === platform)?.reason;
                        const available = known.filter((s) => !why(s)).length;
                        const reason =
                          statuses.length > 1
                            ? statuses
                                .map(
                                  (s) =>
                                    s.member.label +
                                    ": " +
                                    (s.problem ??
                                      (s.missing ? (why(s) ?? t("Available")) : t("Not added"))),
                                )
                                .join("\n")
                            : why(known[0]);
                        const label =
                          (platform === "ios" ? "iOS" : "Android") +
                          " " +
                          (!available
                            ? t("not available")
                            : available < known.length
                              ? t("available on some")
                              : t("available"));
                        return (
                          <Button
                            key={platform}
                            variant="ghost"
                            size="icon-xs"
                            data-missing={!available}
                            data-partial={available > 0 && available < known.length}
                            aria-label={title + ": " + label}
                            onMouseEnter={(e) => {
                              const anchor = e.currentTarget;
                              clearTimeout(delay.current);
                              delay.current = setTimeout(() => show({ anchor, label, reason }), 150);
                            }}
                            onMouseLeave={hide}
                            onClick={(e) => {
                              clearTimeout(delay.current);
                              show({ anchor: e.currentTarget, label, reason });
                            }}
                          >
                            {platform === "ios" ? <AppleIcon /> : <AndroidIcon />}
                          </Button>
                        );
                      })}
                    </div>
                  )
                )}
                {source && (
                  <div className="row">
                    <Button
                      variant="outline"
                      disabled={disabled}
                      onClick={() =>
                        edit("kind" in source ? { kind: source.kind, source } : { kind: "ssh", source })
                      }
                    >
                      {t("Edit")}
                    </Button>
                    <Button
                      variant="muted"
                      size="icon-sm"
                      aria-label={t("More")}
                      aria-haspopup="menu"
                      disabled={disabled}
                      onClick={(e) => open({ anchor: e.currentTarget, items })}
                    >
                      <EllipsisVertical />
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </Group>
      </div>
      {notice && <p role="status">{notice}</p>}
      {failure && <p role="alert">{failure}</p>}
      {menu && (
        <ActionMenu {...menu} label={t("Device sources")} align="end" onClose={() => open(undefined)} />
      )}
      {card && (
        <Popover
          anchor={card.anchor}
          label={card.label}
          className="device-info"
          side="top"
          align="end"
          initialFocus="none"
          onClose={() => show(undefined)}
        >
          <div onMouseEnter={() => clearTimeout(delay.current)} onMouseLeave={hide}>
            <h3>{card.label}</h3>
            {card.reason && <p>{card.reason}</p>}
          </div>
        </Popover>
      )}
      {editing && (
        <DeviceEditor
          {...{ editing, machines, sources, gateway, members }}
          close={() => edit(undefined)}
        />
      )}
    </>
  );
}

export const AppleIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
  </svg>
);

export const AndroidIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path
      d="m8 3-1-2m9 2 1-2"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
    />
    <path
      fillRule="evenodd"
      d="M5 10a7 7 0 0 1 14 0H5Zm4-4a.8.8 0 1 0 0 1.6A.8.8 0 0 0 9 6Zm6 0a.8.8 0 1 0 0 1.6A.8.8 0 0 0 15 6Z"
    />
    <path d="M5 11h14v7a2 2 0 0 1-2 2v2a1.5 1.5 0 0 1-3 0v-2h-4v2a1.5 1.5 0 0 1-3 0v-2a2 2 0 0 1-2-2v-7Z" />
    <rect x="1" y="11" width="3" height="8" rx="1.5" />
    <rect x="20" y="11" width="3" height="8" rx="1.5" />
  </svg>
);
