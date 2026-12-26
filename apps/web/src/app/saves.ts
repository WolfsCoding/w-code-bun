import type { Project, State, Thread } from "@w-code/contracts";

/** One `persist` call. Without a project it only carries the state they share. */
type Save = { project?: string; threads: Thread[]; removed: string[] };

/**
 * Knows what the host has, so that a save sends only the threads that changed since. An unchanged
 * thread stays the same object.
 */
export function stateSaves(saved: Thread[]) {
  const byId = (threads: Thread[]) => new Map(threads.map((thread) => [thread.id, thread]));
  const sent = new Map(
    [...Map.groupBy(saved, (thread) => thread.project)].map(([id, threads]) => [id, byId(threads)]),
  );
  // What else the row of a project holds, by its id. The state they share is under "".
  const rows = new Map<string, string>();
  return {
    /** What has to be sent now, in this order. It counts as sent. */
    take({ threads, ...shared }: State, projects: Project[], scratch?: string): Save[] {
      const { current, installed, theme, fontSize, wordWrap, recovery = {} } = shared;
      const listed = new Set(projects.map(({ id }) => id));
      const now = byId(threads);
      const changes: Save[] = [];
      const removals: Save[] = [];
      for (const { id, root } of projects) {
        const mine = byId(threads.filter((thread) => thread.project === id));
        const known = sent.get(id) ?? new Map<string, Thread>();
        const changed = [...mine.values()].filter((thread) => known.get(thread.id) !== thread);
        const removed = [...known.keys()].filter(
          (thread) => !mine.has(thread) && (!now.has(thread) || listed.has(now.get(thread)!.project)),
        );
        const selected = !!current && mine.has(current) && current;
        const settings = [installed, theme, fontSize, wordWrap];
        const row = JSON.stringify([recovery[root], selected, settings]);
        // Nothing was ever saved for a scratch project without threads.
        if (id === scratch && !mine.size && !known.size && !rows.has(id)) continue;
        if (changed.length || rows.get(id) !== row)
          changes.push({ project: id, threads: changed, removed: [] });
        if (removed.length) removals.push({ project: id, threads: [], removed });
        rows.set(id, row);
        sent.set(id, mine);
      }
      // A moved thread is saved where it went before it leaves its old project.
      const saves = [...changes, ...removals];
      const rest = JSON.stringify(shared);
      if (!saves.length && rows.get("") !== rest) saves.push({ threads: [], removed: [] });
      if (saves.length) rows.set("", rest);
      return saves;
    },
    /** The host did not get these, so the next save sends them again. */
    failed(saves: Save[]) {
      rows.delete("");
      for (const { project, threads, removed } of saves) {
        if (project === undefined) continue;
        rows.delete(project);
        const known = sent.get(project);
        for (const id of [...threads.map((thread) => thread.id), ...removed])
          known?.set(id, {} as Thread);
      }
    },
    /** The project left the list. Its threads stay saved. */
    forget(project: string) {
      sent.delete(project);
      rows.delete(project);
    },
  };
}
