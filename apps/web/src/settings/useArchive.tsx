import { useEffect, useRef, useState } from "react";
import type { Info, Methods, Thread } from "@w-code/contracts";
import type { Preferences } from "@w-code/preferences";
import { Layers, Monitor, Server } from "@w-code/icons";
import { call } from "../app/api";
import { t } from "../i18n";
import { groupKeys, groupProjects } from "../projects/order";
import { tileText } from "../projects/model";
import { useRemotes } from "../projects/useRemotes";
import { Select } from "../ui/Select";
import type { ScopeBarProps } from "./ScopeBar";
import type { ArchiveItem } from "./archive";

type Snapshot = ReturnType<Methods["archiveIndex"]>;
type Source = { id: string; label: string; readOnly: boolean; data?: Snapshot; error?: string };
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const scoped = (machine: string, id: string) => (machine ? JSON.stringify([machine, id]) : id);

function useSources(linked: boolean, hidden: string) {
  const [sources, set] = useState<Source[]>([]);
  const revisions = useRef(new Map<string, number>());
  const [loading, load] = useState(linked || !!hidden);
  const [error, fail] = useState("");
  async function refresh(id: string) {
    const revision = (revisions.current.get(id) ?? 0) + 1;
    revisions.current.set(id, revision);
    const update = (patch: Partial<Source>) => {
      if (revisions.current.get(id) === revision)
        set((list) => list.map((item) => (item.id === id ? { ...item, ...patch } : item)));
    };
    try {
      const data = await (id ? call("archiveIndex", id) : call("archiveIndex"));
      update({ data, error: undefined });
    } catch (reason) {
      update({ error: message(reason) });
    }
  }
  useEffect(() => {
    let active = true;
    async function read() {
      const machines = linked
        ? await call("machines", { type: "list" }).then(
            (reply) => reply.machines,
            (reason) => {
              if (active) fail(message(reason));
              return [];
            },
          )
        : [];
      const next: Source[] = machines
        .filter((m) => !m.disabled && m.link && m.link !== "off")
        .map((m) => ({ id: m.id, label: m.alias || m.label, readOnly: m.link === "read" }));
      if (hidden) next.unshift({ id: "", label: t("Local"), readOnly: false });
      if (!active) return;
      set(next);
      await Promise.all(next.map((source) => refresh(source.id)));
    }
    load(linked || !!hidden);
    fail("");
    read()
      .catch((reason) => active && fail(message(reason)))
      .finally(() => active && load(false));
    return () => {
      active = false;
    };
  }, [linked, hidden]);

  async function edit(thread: ArchiveItem, action: "delete" | "unarchive") {
    const { machine, original, id } = thread;
    const ok = await (machine
      ? call("editArchivedThread", original, id, action, machine)
      : call("editArchivedThread", original, id, action));
    if (!ok) throw Error(t("Archived thread action failed"));
    set((list) =>
      list.map((source) =>
        source.id === machine && source.data
          ? {
              ...source,
              data: { ...source.data, threads: source.data.threads.filter((entry) => entry.id !== id) },
            }
          : source,
      ),
    );
    void refresh(machine);
  }
  return { sources, loading, error, edit };
}

export function useArchive(
  scope: ScopeBarProps,
  info: Info,
  preferences: Preferences,
  threads: Thread[],
) {
  const { projects } = scope;
  const { sources, loading, error, edit } = useSources(
    !!info.remote && !info.remote.device,
    projects.archived.map((project) => project.id).join("\n"),
  );
  const machines = sources.filter((source) => source.id);
  const [environment, select] = useState("*");
  const [remoteProject, pick] = useState<string>();
  const [narrow, narrowTo] = useState<string>();
  const local = [...projects.list, ...projects.archived];
  const remotes = useRemotes(machines.length ? local : []);
  const keys = groupKeys(remotes, preferences);
  const all = [...local];
  const owner = new Map<string, string>();
  for (const source of machines) {
    if (!source.data) continue;
    const grouped = groupKeys(source.data.remotes ?? {}, preferences);
    for (const project of source.data.projects) {
      const id = scoped(source.id, project.id);
      if (grouped[project.id]) keys[id] = grouped[project.id];
      owner.set(id, source.id);
      // A file icon is relative to its own host and must never be opened here.
      all.push({
        ...project,
        id,
        icon:
          project.icon && project.icon.kind !== "file"
            ? project.icon
            : { kind: "monogram", text: tileText(project.name), color: "gray" },
      });
    }
  }
  const groups = machines.length ? groupProjects(all, all, keys) : scope.groups;
  const chosen = remoteProject ?? scope.group?.[0].id;
  const group = groups.find((items) => items.some((item) => item.id === chosen));
  const checkout = narrow
    ? group?.find((item) => item.id === narrow)
    : remoteProject
      ? undefined
      : scope.checkout;
  const active = (id: string) => environment === "*" || id === environment;
  const selected = (checkout ? [checkout] : (group ?? all)).filter((project) =>
    active(owner.get(project.id) ?? ""),
  );
  const ids = new Set(selected.map((project) => project.id));
  const entries: ArchiveItem[] = [];
  function add(
    data: Snapshot["threads"],
    machine: string,
    label: string,
    readOnly: boolean,
    stored: boolean,
  ) {
    for (const thread of data) {
      const project = scoped(machine, thread.project);
      if (!ids.has(project)) continue;
      entries.push({
        ...thread,
        project,
        original: thread.project,
        key: scoped(machine, thread.id),
        machine,
        label,
        readOnly,
        stored,
      });
    }
  }
  add(
    threads.filter((thread) => thread.archivedAt && !thread.side),
    "",
    t("Local"),
    !!info.remote?.scopes && !info.remote.scopes.includes("operate"),
    false,
  );
  for (const source of sources) {
    if (!source.data) continue;
    const data = source.id
      ? source.data.threads
      : source.data.threads.filter((thread) =>
          projects.archived.some((project) => project.id === thread.project),
        );
    add(data, source.id, source.label, source.readOnly || !source.data.writable, true);
  }
  const multiple = new Set(entries.map((entry) => entry.machine)).size > 1;
  const logical = new Map(
    multiple ? groups.flatMap((items) => items.map((item) => [item.id, items[0]] as const)) : [],
  );
  const bar: ScopeBarProps = !machines.length
    ? scope
    : {
        projects,
        groups,
        group,
        checkout,
        machine: (
          <Select
            label={t("Environment scope")}
            value={environment}
            options={[
              ["*", t("All environments"), <Layers />],
              ["", t("Local"), <Monitor />],
              ...machines.map((source) => [source.id, source.label, <Server />] as const),
            ]}
            onChange={select}
          />
        ),
        chooseProject(id) {
          narrowTo(undefined);
          if (id && owner.has(id)) pick(id);
          else {
            pick(undefined);
            scope.chooseProject(id);
          }
        },
        chooseCheckout(id) {
          const next = id ?? group?.[0].id;
          narrowTo(id);
          if (next && owner.has(next)) {
            pick(next);
          } else {
            pick(undefined);
            if (!id && next && remoteProject) scope.chooseProject(next);
            scope.chooseCheckout(id);
          }
        },
      };
  const errors = sources
    .filter((source) => active(source.id) && source.error)
    .map((source) => source.label + " · " + source.error);
  return {
    bar,
    selected,
    entries,
    multiple,
    logical,
    edit,
    loading,
    error: error || errors.join(" · "),
  };
}
