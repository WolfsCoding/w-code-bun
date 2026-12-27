import { useEffect, useRef, useState } from "react";
import type { Info, Methods } from "@w-code/contracts";
import { resolvePreferences, type PreferencePatch } from "@w-code/preferences";
import { maintenanceKeys } from "@w-code/preferences/background";
import { call } from "../app/api";
import { t } from "../i18n";
import type { SettingsController } from "./preferences";

type Snapshot = ReturnType<Methods["maintenanceSettings"]>;
type Host = { id: string; label: string; writable: boolean; data?: Snapshot };
type CleanupState = ReturnType<Methods["maintenance"]>;

export async function readCleanup(hosts: Host[], run = false) {
  const states = await Promise.all(
    hosts.map(async ({ id, label, writable }) => {
      const args: [true] | [] = run && writable ? [true] : [];
      try {
        const state = id
          ? ((await call("linkedMaintenance", id, "maintenance", args)) as CleanupState)
          : await call("maintenance", ...args);
        return { ...state, label, enabled: state.enabled && writable };
      } catch (error) {
        throw Error(label + ": " + String(error));
      }
    }),
  );
  return states;
}

export function useMaintenanceHosts(info: Info, controller: SettingsController) {
  const [links, setLinks] = useState<Host[]>([]);
  const [selected, select] = useState("");
  const [error, warn] = useState("");
  const [pending, setPending] = useState(false);
  const queued = useRef(Promise.resolve());
  const linked = !!info.remote && !info.remote.device;
  useEffect(() => {
    if (!linked) return;
    let active = true;
    call("machines", { type: "list" }).then(
      ({ machines }) => {
        if (active)
          setLinks(
            machines
              .filter((m) => m.link && m.link !== "off" && !m.disabled)
              .map((m) => ({
                id: m.id,
                label: m.alias || m.label,
                writable: m.link === "full" && (!m.scopes || m.scopes.includes("settings")),
              })),
          );
      },
      (err) => {
        if (active) warn(String(err));
      },
    );
    return () => {
      active = false;
    };
  }, [linked]);
  const remotes = links.filter((m) => selected === "*" || m.id === selected);
  const ids = remotes.map((m) => m.id).join(",");
  const local: Host = {
    id: "",
    label: t("Local"),
    writable: !info.remote?.scopes || info.remote.scopes.includes("settings"),
    data: { stored: controller.stored, agentFeedback: info.agentFeedback },
  };
  const hosts = selected && selected !== "*" ? remotes : [local, ...remotes];
  const first = hosts[0];
  const loading = !first || hosts.some((h) => !h.data);
  async function refresh(patch?: PreferencePatch) {
    const results = await Promise.allSettled(
      remotes.map(async (host) => {
        try {
          const data = (await call(
            "linkedMaintenance",
            host.id,
            "maintenanceSettings",
            patch ? [patch] : [],
          )) as Snapshot;
          setLinks((old) => old.map((h) => (h.id === host.id ? { ...h, data } : h)));
        } catch (err) {
          throw Error(host.label + ": " + String(err));
        }
      }),
    );
    warn(results.flatMap((r) => (r.status === "rejected" ? [r.reason.message] : [])).join("\n"));
  }
  function enqueue(patch?: PreferencePatch) {
    setPending(true);
    const task = (queued.current = queued.current.then(() => refresh(patch)));
    void task.finally(() => {
      if (task === queued.current) setPending(false);
    });
  }
  useEffect(() => {
    warn("");
    if (ids) enqueue();
  }, [ids]);
  const stored = first?.data?.stored ?? controller.stored;
  const prefs = resolvePreferences(stored, "device");
  const mixed = remotes.some((m) => {
    if (!m.data) return false;
    const other = resolvePreferences(m.data.stored, "device");
    return maintenanceKeys.some((key) => prefs[key] !== other[key]);
  });
  const writable = hosts.every((h) => h.writable);
  const scoped: SettingsController = {
    ...controller,
    stored,
    preferences: prefs,
    write(scope, patch) {
      if (!writable || loading) return;
      if (!first.id) controller.write(scope, patch);
      if (remotes.length) enqueue(patch);
    },
  };
  return {
    links,
    selected,
    select,
    hosts,
    first,
    loading,
    error,
    pending,
    writable,
    mixed,
    scoped,
    retry: () => enqueue(),
  };
}
