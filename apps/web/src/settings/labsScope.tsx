import { useEffect, useState } from "react";
import type { LabsSnapshot } from "@w-code/contracts";
import { serverLabs, type ServerLab, type LabsPatch } from "@w-code/preferences";
import { call } from "../app/api";
import { Select } from "../ui/Select";
import { t } from "../i18n";

type Machine = { id: string; label: string; data?: LabsSnapshot; error?: string };
export function serverSetting(id: string): id is ServerLab {
  return serverLabs.some((key) => id === key);
}

export function useLabsScope(linked: boolean, localFast: boolean) {
  const [machines, setMachines] = useState<Machine[]>([]);
  const [selected, select] = useState("");
  const [error, warn] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!linked) return;
    let live = true;
    void call("machines", { type: "list" }).then(
      ({ machines }) => {
        if (live)
          setMachines(
            machines
              .filter((m) => m.link && m.link !== "off" && !m.disabled)
              .map((m) => ({ id: m.id, label: m.alias || m.label })),
          );
      },
      (err) => {
        if (live) warn(String(err));
      },
    );
    return () => {
      live = false;
    };
  }, [linked]);
  const active = machines.filter((m) => selected === "*" || selected === m.id);
  const local = !selected || selected === "*";
  const ids = active.map((m) => m.id).join(",");
  useEffect(() => {
    if (!ids) return;
    let live = true;
    for (const { id } of active) {
      void call("labsSettings", id).then(
        (data) => {
          if (live)
            setMachines((old) => old.map((m) => (m.id === id ? { ...m, data, error: undefined } : m)));
        },
        (err) => {
          if (live)
            setMachines((old) =>
              old.map((m) => (m.id === id ? { ...m, data: undefined, error: String(err) } : m)),
            );
        },
      );
    }
    return () => {
      live = false;
    };
  }, [ids, selected]);
  const remotes = active.flatMap((m) => (m.data ? [m.data] : []));
  const ready = active.length === remotes.length && (local || remotes.length > 0);
  async function write(patch: LabsPatch) {
    if (!active.length) return;
    warn("");
    setSaving(true);
    const failures: string[] = [];
    await Promise.all(
      active.map(async ({ id, label }) => {
        try {
          const data = await call("labsSettings", id, patch);
          setMachines((old) => old.map((m) => (m.id === id ? { ...m, data } : m)));
        } catch (err) {
          failures.push(label + ": " + String(err));
        }
      }),
    );
    warn(failures.join("\n"));
    setSaving(false);
  }
  return {
    local,
    ready,
    write,
    remotes,
    disabled: (id: ServerLab) => saving || !ready || remotes.some((m) => m.locked.includes(id)),
    fastCheckout: ready && (!local || localFast) && remotes.every((m) => m.fastCheckout),
    bar: (
      <>
        {!!machines.length && (
          <div className="pref-scope">
            {t("Apply server settings to")}
            <Select
              label={t("Environment scope")}
              value={selected}
              options={[
                ["*", t("All environments")],
                ["", t("Local")],
                ...machines.map((m) => [m.id, m.label] as const),
              ]}
              onChange={(id) => {
                select(id);
                warn("");
                setMachines((old) => old.map(({ id, label }) => ({ id, label })));
              }}
            />
          </div>
        )}
        {error && <p role="alert">{error}</p>}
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
      </>
    ),
  };
}
