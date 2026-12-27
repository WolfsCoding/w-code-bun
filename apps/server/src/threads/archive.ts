import type { Methods, Thread } from "@w-code/contracts";
import type { Device, Machine } from "@w-code/remote/types";
import { unarchive } from "@w-code/contracts/placement";
import type { projectStore } from "../projects/projects";
import { syncResult } from "./persistence";

type Snapshot = ReturnType<Methods["archiveIndex"]>;
type Context = { device?: Device };
type Dependencies = {
  store: ReturnType<typeof projectStore>;
  changed: () => void;
  machines: () => Machine[];
  ask: (id: string, method: string, args: unknown[]) => Promise<unknown>;
  running: (id: string) => boolean;
  forget: (thread: Thread, root: string, kept: Thread[]) => void;
  stopped: () => Promise<unknown>;
};

export function archiveMethods({
  store,
  changed,
  machines,
  ask,
  running,
  forget,
  stopped,
}: Dependencies) {
  function checkLink(device: Device | undefined, id: string, edit: boolean) {
    const target = machines().find((machine) => machine.id === id);
    if (device || !target?.link || target.link === "off" || target.disabled)
      throw Error("Link this environment before opening its threads.");
    if (edit && target.link === "read") throw Error("This link is read-only.");
  }

  return {
    async archiveIndex(this: Context, machine?: string): Promise<Snapshot> {
      if (machine !== undefined) {
        checkLink(this.device, machine, false);
        const snapshot = (await ask(machine, "archiveIndex", [])) as Snapshot;
        if (!Array.isArray(snapshot?.projects) || !Array.isArray(snapshot?.threads))
          throw Error("Could not load archived threads");
        // A link with thread access alone may have no access to Git metadata.
        const remotes = await ask(machine, "projectRemotes", []).catch(() => undefined);
        return { ...snapshot, remotes: remotes as Snapshot["remotes"] };
      }
      // A local page already holds the open projects' threads. A linked machine does not.
      const linked = this.device?.kind === "machine";
      const projects = store.list().filter((project) => linked || project.archived);
      const threads = projects.flatMap((project) =>
        store
          .threads(project)
          .filter((thread) => thread.archivedAt && !thread.side)
          .map(
            ({ id, project, title, createdAt, updated, archivedAt, branch, pullRequests, issues }) => ({
              id,
              project,
              title,
              createdAt,
              updated,
              archivedAt,
              branch,
              pullRequests,
              issues,
            }),
          ),
      );
      const writable = !this.device?.scopes || this.device.scopes.includes("operate");
      return {
        threads,
        writable,
        projects: projects.map(({ id, name, root, icon }) => ({ id, name, root, icon })),
      };
    },
    async editArchivedThread(
      this: Context,
      projectId: string,
      id: string,
      action: "unarchive" | "delete",
      machine?: string,
    ) {
      if (machine !== undefined) {
        checkLink(this.device, machine, true);
        return (await ask(machine, "editArchivedThread", [projectId, id, action])) === true;
      }
      const project = store.find(projectId);
      if (!project || (!project.archived && this.device?.kind !== "machine"))
        throw Error("The project is no longer archived.");
      const threads = store.threads(project);
      const target = threads.find((thread) => thread.id === id);
      if (!target?.archivedAt || target.side) throw Error("The thread is no longer archived.");
      // Read, validate and save synchronously, before another page can change this thread.
      function save(next: Thread[]) {
        if (project?.archived) syncResult(store.effects.writeArchived(projectId, next));
        else {
          const state = store.read();
          const current =
            threads.some((thread) => thread.id === state.current) &&
            !next.some((thread) => thread.id === state.current)
              ? null
              : state.current;
          store.write({ ...state, current, threads: next }, [projectId]);
        }
        changed();
      }
      if (action === "unarchive") {
        save(
          threads.map((thread) => (thread === target ? { ...thread, ...unarchive(thread) } : thread)),
        );
        return true;
      }
      if (action !== "delete") throw Error("Unknown archive action.");
      const removed = new Set([id]);
      for (const parent of removed)
        for (const thread of threads)
          if (thread.side && thread.parent === parent) removed.add(thread.id);
      if ([...removed].some(running)) throw Error("Stop this thread before deleting it.");
      const kept = threads
        .filter((thread) => !removed.has(thread.id))
        .map((thread) =>
          thread.parent && removed.has(thread.parent) ? { ...thread, parent: undefined } : thread,
        );
      for (const thread of threads)
        if (removed.has(thread.id)) forget(thread, thread.worktree ?? project.root, kept);
      save(kept);
      await stopped();
      return true;
    },
  };
}
