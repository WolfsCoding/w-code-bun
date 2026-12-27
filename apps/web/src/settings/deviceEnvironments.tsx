import { useEffect, useState } from "react";
import { Layers, Monitor, Server } from "@w-code/icons";
import type { DeviceState } from "@w-code/devices";
import { request, type Environment, type Snapshot } from "./deviceRequests";
import { resolvePreferences } from "@w-code/preferences";
import { isDecided } from "@w-code/policy";
import { call } from "../app/api";
import { t } from "../i18n";
import { Select } from "../ui/Select";
import type { ControlProps } from "./Controls";
import { ScopeBar, type ScopeBarProps } from "./ScopeBar";
import { DeviceSettings } from "./DeviceSettings";

type Remote = { id: string; label: string; readOnly: boolean; data?: Snapshot; error?: string };

export function DeviceEnvironments({
  controller,
  scope,
  state,
  bar,
  linked,
  readOnly,
}: ControlProps & { state?: DeviceState; bar: ScopeBarProps; linked: boolean; readOnly: boolean }) {
  const [remotes, setRemotes] = useState<Remote[]>([]);
  const [selected, select] = useState("");
  const [local, setLocal] = useState<Snapshot["sources"]>({ sources: [] });
  const [problem, report] = useState("");
  const [project, pick] = useState("");

  useEffect(() => {
    let live = true;
    const fail = (error: Error) => {
      if (live) report(error.message);
    };
    void call("deviceSources").then((value) => {
      if (live) setLocal(value);
    }, fail);
    if (linked)
      void call("machines", { type: "list" }).then(({ machines }) => {
        if (!live) return;
        setRemotes(
          machines
            .filter((m) => m.link && m.link !== "off" && !m.disabled)
            .map((m) => ({
              id: m.id,
              label: m.alias || m.label,
              readOnly: m.link !== "full" || (!!m.scopes && !m.scopes.includes("settings")),
            })),
        );
      }, fail);
    return () => {
      live = false;
    };
  }, [linked]);
  const active = remotes.filter((m) => selected === "*" || selected === m.id);
  const ids = active.map((m) => m.id).join(",");
  useEffect(() => {
    if (!ids) return;
    let live = true;
    const pending = new Set<string>();
    const refresh = async (id: string) => {
      if (pending.has(id)) return;
      pending.add(id);
      try {
        const data = await request(id, "deviceSettings");
        if (live)
          setRemotes((old) => old.map((m) => (m.id === id ? { ...m, data, error: undefined } : m)));
      } catch (error) {
        if (live)
          setRemotes((old) =>
            old.map((m) => (m.id === id ? { ...m, data: undefined, error: String(error) } : m)),
          );
      } finally {
        pending.delete(id);
      }
    };
    const read = () => {
      for (const machine of active) void refresh(machine.id);
    };
    read();
    const timer = setInterval(read, 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [ids]);
  const localSettings = resolvePreferences(controller.stored, "device");
  const projectScope = selected && selected !== "*" ? !!project : scope === "project";
  const members: Environment[] = [];
  if (!selected || selected === "*")
    members.push({
      id: "",
      label: t("Local"),
      readOnly,
      settings: localSettings,
      state,
      ...local,
      access: resolvePreferences(controller.stored, scope).agentDevices,
      override:
        scope === "project" &&
        controller.members.some((id) => controller.storedOf(id).project.agentDevices !== undefined),
      locked: (["devices", "agentDevices", "deviceMachines"] as const).filter((key) =>
        isDecided(controller.stored.policy, key),
      ),
      async write(patch, reset) {
        controller.write(projectScope ? "project" : "device", reset ? { agentDevices: null } : patch);
      },
      update: (sources) => setLocal((value) => ({ ...value, sources })),
    });
  for (const { id, label, data, readOnly } of active) {
    if (!data) continue;
    const target =
      selected === "*"
        ? data.projects.find((item) => bar.group?.some((p) => p.id === item.id))
        : data.projects.find((p) => p.id === project);
    if (projectScope && !target) continue;
    members.push({
      id,
      label,
      readOnly,
      settings: data.settings,
      ...data.sources,
      state: data.state,
      locked: data.locked,
      access: target?.agentDevices ?? data.settings.agentDevices,
      override: target?.agentDevices !== undefined,
      async write(patch, reset) {
        const next = await request(id, "deviceSettings", patch, target?.id, reset);
        setRemotes((old) => old.map((m) => (m.id === id ? { ...m, data: next } : m)));
      },
      update: (sources) =>
        setRemotes((old) =>
          old.map((m) =>
            m.id === id && m.data
              ? { ...m, data: { ...m.data, sources: { ...m.data.sources, sources } } }
              : m,
          ),
        ),
    });
  }
  const machine = remotes.length ? (
    <Select
      label={t("Environment scope")}
      value={selected}
      options={[
        ["*", t("All environments"), <Layers />],
        ["", t("Local"), <Monitor />],
        ...remotes.map((m) => [m.id, m.label, <Server />] as const),
      ]}
      onChange={(value) => {
        select(value);
        pick("");
        bar.chooseProject();
      }}
    />
  ) : undefined;
  const remote = active[0]?.data;
  return (
    <>
      {selected && selected !== "*" ? (
        <div className="pref-scope">
          {t("Applying settings for")}
          <Select
            label={t("Project scope")}
            value={project}
            options={[
              ["", t("All projects")],
              ...(remote?.projects ?? []).map((p) => [p.id, p.name] as const),
            ]}
            onChange={pick}
          />
          {t("on")} {machine}
        </div>
      ) : bar.groups.length ? (
        <ScopeBar {...bar} machine={machine} />
      ) : (
        machine
      )}
      {problem && <p role="alert">{problem}</p>}
      {active.map((m) =>
        m.error ? (
          <p key={m.id} role="alert">
            {m.label}: {m.error}
          </p>
        ) : !m.data ? (
          <p key={m.id} role="status">
            {m.label} · {t("Loading…")}
          </p>
        ) : null,
      )}
      {members.length > 0 && (
        <DeviceSettings
          key={selected + ids + members.map((m) => m.id).join()}
          controller={controller}
          scope={projectScope ? "project" : "device"}
          members={members}
        />
      )}
    </>
  );
}
