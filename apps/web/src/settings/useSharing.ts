import { useEffect, useRef, useState } from "react";
import type { Info } from "@w-code/contracts";
import type { ConnectSnapshot } from "@w-code/connect/types";
import {
  standardScopes,
  type AccessAction,
  type AccessReply,
  type AccessSnapshot,
  type Machine,
  type MachineReply,
  type OutsideReply,
  type GuestReply,
} from "@w-code/remote/types";
import { call } from "../app/api";

export type Environment = {
  id: string;
  label: string;
  machine?: Machine;
  access?: AccessSnapshot;
  error?: string;
};
export const legacyScopes = standardScopes.filter(
  (scope) => scope !== "viewAccess" && scope !== "manageAccess",
);
export function grants(data: AccessSnapshot) {
  return !data.current ? standardScopes : (data.scopes ?? legacyScopes);
}
export function canManage(env: Environment) {
  return !!env.access && grants(env.access).includes("manageAccess");
}
export function requestAccess(id: string, action: AccessAction, paired = false): Promise<AccessReply> {
  return id ? call("sharing", action, id) : paired ? call("sharing", action) : call("access", action);
}
export type SharingData = {
  environments: Environment[];
  machines?: MachineReply;
  outside?: OutsideReply;
  guests?: GuestReply;
  connect?: ConnectSnapshot;
};
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useSharing(info: Info) {
  const local = !!info.remote && !info.remote.device;
  const [data, setData] = useState<SharingData>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const revision = useRef(0);
  const reading = useRef(new Set<string>());

  async function refresh() {
    const current = ++revision.current;
    try {
      const [access, machines, outside, connect, guests] = await Promise.all([
        info.remote ? requestAccess("", { type: "snapshot" }, !local) : undefined,
        local ? call("machines", { type: "list" }) : undefined,
        local ? call("outsideAgents", { type: "list" }) : undefined,
        info.connectAvailable ? call("connect", { type: "snapshot" }) : undefined,
        local ? call("guests", { type: "list" }) : undefined,
      ]);
      if (current !== revision.current) return;
      const home: Environment = {
        id: "",
        label: access?.label ?? connect?.label ?? "This machine",
        access,
      };
      const others = machines?.machines.filter((m) => !m.disabled) ?? [];
      const environments: Environment[] = [
        home,
        ...others.map((machine) => ({ id: machine.id, label: machine.label, machine })),
      ];
      const pinned = (env: Environment) => Number(!!(env.machine ?? machines?.local)?.pinned);
      environments.sort((a, b) => pinned(b) - pinned(a));
      setData((previous) => ({
        machines,
        outside,
        connect,
        guests,
        environments: environments.map((env) => {
          if (!env.machine?.connected) return env;
          const old = previous?.environments.find((item) => item.id === env.id);
          return { ...env, access: old?.access, error: old?.error };
        }),
      }));
      // A slow or unreachable machine must never block local controls.
      for (const env of environments) {
        if (!env.machine?.connected || reading.current.has(env.id)) continue;
        reading.current.add(env.id);
        const update = (patch: Partial<Environment>) => {
          if (current !== revision.current) return;
          setData(
            (previous) =>
              previous && {
                ...previous,
                environments: previous.environments.map((item) =>
                  item.id === env.id ? { ...env, ...patch } : item,
                ),
              },
          );
        };
        void requestAccess(env.id, { type: "snapshot" })
          .then(
            (access) => update({ access }),
            (reason) => update({ error: message(reason) }),
          )
          .finally(() => reading.current.delete(env.id));
      }
    } catch (reason) {
      if (current === revision.current) setError(message(reason));
    }
  }
  useEffect(() => {
    let stopped = false;
    let timer: number;
    async function poll() {
      if (!writing.current && !document.hidden && !reading.current.size) await refresh();
      if (!stopped) timer = window.setTimeout(poll, 3000);
    }
    void poll();
    return () => {
      stopped = true;
      revision.current++;
      clearTimeout(timer);
    };
  }, [local, info.connectAvailable]);

  async function run(work: () => Promise<unknown>) {
    if (writing.current) return false;
    writing.current = true;
    revision.current++;
    setBusy(true);
    setError("");
    try {
      await work();
      return true;
    } catch (reason) {
      setError(message(reason));
      return false;
    } finally {
      await refresh();
      writing.current = false;
      setBusy(false);
    }
  }
  async function create(id: string, action: Extract<AccessAction, { type: "code" }>) {
    const { code, ...access } = await requestAccess(id, action, !local);
    if (!code) throw Error("Could not create pairing link.");
    // Keep a new link visible while a slower remote snapshot is still loading.
    setData(
      (previous) =>
        previous && {
          ...previous,
          environments: previous.environments.map((env) => (env.id === id ? { ...env, access } : env)),
        },
    );
    return code;
  }
  return { data, error, busy, run, create, clear: () => setError(""), paired: !!info.remote?.device };
}
export type Sharing = ReturnType<typeof useSharing>;
