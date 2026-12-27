import { useEffect, useRef, useState } from "react";
import type { Machine } from "@w-code/remote/types";
import type { Methods, TaskIndex, TaskMethod } from "@w-code/contracts";
import type { TaskList } from "@w-code/tasks";
import { call, callIn } from "../app/api";

export function onMachine(machine?: string) {
  return async function request<M extends TaskMethod>(
    name: M,
    ...args: Parameters<Methods[M]>
  ): Promise<ReturnType<Methods[M]>> {
    if (machine) return (await call("linkedTask", machine, name, args)) as ReturnType<Methods[M]>;
    if (name === "worktreeStart")
      return (await callIn(args[0] as string, "worktreeStart")) as ReturnType<Methods[M]>;
    return (call as (name: string, ...args: unknown[]) => Promise<ReturnType<Methods[M]>>)(
      name,
      ...args,
    );
  };
}

export type Source = { machine: Machine; data?: TaskIndex; error?: string; version: number };
/** Keep each host independent. Slow or disconnected machines never hold up the local list. */
export function useTaskMachines(enabled: boolean) {
  const [sources, set] = useState<Source[]>([]);
  const [failure, fail] = useState("");
  const revisions = useRef(new Map<string, number>());
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const pending = new Set<string>();
    async function fetchIndex(machine: Machine) {
      const { id } = machine;
      if (pending.has(id)) return;
      pending.add(id);
      const revision = revisions.current.get(id);
      let data: TaskIndex | undefined;
      let error: string | undefined;
      try {
        data = await onMachine(id)("taskIndex");
        if (
          !Array.isArray(data?.list?.tasks) ||
          !Array.isArray(data.projects) ||
          !Array.isArray(data.threads)
        )
          throw Error("Invalid task list.");
      } catch (reason) {
        error = (reason as Error).message;
        data = undefined;
      }
      pending.delete(id);
      if (live && revision === revisions.current.get(id))
        set((old) =>
          old.map((item) =>
            item.machine.id === id
              ? { ...item, data: data ?? item.data, error, version: item.version + 1 }
              : item,
          ),
        );
    }
    async function refresh() {
      try {
        const reply = await call("machines", { type: "list" });
        if (!live) return;
        const machines = reply.machines.filter((m) => !m.disabled && m.link && m.link !== "off");
        set((old) =>
          machines.map((machine) => ({
            version: 0,
            ...old.find((item) => item.machine.id === machine.id),
            machine,
          })),
        );
        fail("");
        for (const machine of machines) void fetchIndex(machine);
      } catch (reason) {
        if (live) fail((reason as Error).message);
      }
    }
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 10000);
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [enabled]);
  function show(machine: string, list: TaskList) {
    revisions.current.set(machine, (revisions.current.get(machine) ?? 0) + 1);
    set((old) =>
      old.map((item) =>
        item.machine.id === machine && item.data
          ? { ...item, data: { ...item.data, list }, version: item.version + 1 }
          : item,
      ),
    );
  }
  return { sources, show, failure };
}
