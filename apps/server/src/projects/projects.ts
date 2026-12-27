import type { Database } from "bun:sqlite";
import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import type { Project, ProjectPatch, State, Thread } from "@w-code/contracts";
import { withSteps } from "@w-code/contracts/transcript";
import { Context, Effect, Layer } from "effect";
import { makeThreadRows, stepStore, type ThreadRows } from "../threads/threadRows";
import { persist, syncMethod, syncResult } from "../threads/persistence";

type Recovery = NonNullable<State["recovery"]>[string];
// One row per project folder. Builds before the project list kept a whole State here, so each
// row still carries the fields those builds require. The threads have rows of their own.
type ProjectRow = Pick<State, "installed" | "theme" | "fontSize" | "wordWrap"> & {
  threads: [];
  current: string | null;
  recovery?: Recovery;
};
type LegacyRow = Omit<State, "threads" | "recovery" | "current"> & {
  threads: Omit<Thread, "project">[];
  recovery?: Recovery;
  current?: string | null;
};
type Shared = Omit<State, "threads">;
// What the user set on a project. A project nobody changed has no row of these.
type Details = Partial<Omit<Project, "id" | "root">> & {
  /** Where the folder is since it moved. The project keeps the id it was added with. */
  folder?: string;
};

const fresh: Shared = { current: null, installed: [], theme: "midnight", fontSize: 13, wordWrap: false };

export function existingFolder(folder: unknown) {
  if (typeof folder !== "string" || !isAbsolute(folder)) throw Error("Enter the full path of a folder.");
  try {
    // The native call returns the name as the disk has it, whatever case was typed.
    const root = realpathSync.native(folder);
    if (statSync(root).isDirectory()) return root;
  } catch {
    // Reported below.
  }
  throw Error("Folder not found: " + folder);
}

/**
 * The project list and the saved threads of one frontend. A custom frontend names itself and
 * never reads the built-in workbench's rows.
 */
function prepareProjects(
  db: Database,
  steps: ReturnType<typeof stepStore>,
  rows: ThreadRows["Service"],
  frontend?: string,
) {
  const owner = frontend ?? "";
  const keyOf = (id: string) => (frontend === undefined ? id : JSON.stringify([id, frontend]));
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects(root TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projectList(
      frontend TEXT NOT NULL, root TEXT NOT NULL, position INTEGER NOT NULL,
      PRIMARY KEY(frontend,root));
    CREATE TABLE IF NOT EXISTS workbench(frontend TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projectDetails(
      frontend TEXT NOT NULL, root TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(frontend,root));
  `);
  const loadRow = db.query<{ data: string }, [string]>("SELECT data FROM projects WHERE root=?");
  const saveRow = db.query("INSERT OR REPLACE INTO projects VALUES (?,?)");
  const dropRow = db.query("DELETE FROM projects WHERE root=?");
  const loadShared = db.query<{ data: string }, [string]>("SELECT data FROM workbench WHERE frontend=?");
  const saveShared = db.query("INSERT OR REPLACE INTO workbench VALUES (?,?)");
  // Details stay when a project is removed, so adding the folder again brings them back.
  const listed = db.query<{ root: string; details: string | null }, [string]>(
    `SELECT l.root, d.data AS details FROM projectList l
      LEFT JOIN projectDetails d ON d.frontend=l.frontend AND d.root=l.root
      WHERE l.frontend=? ORDER BY l.position`,
  );
  const saveDetails = db.query("INSERT OR REPLACE INTO projectDetails VALUES (?,?,?)");
  const dropDetails = db.query("DELETE FROM projectDetails WHERE frontend=? AND root=?");
  const enlist = db.query(
    `INSERT OR IGNORE INTO projectList VALUES (?1,?2,
      (SELECT coalesce(max(position),0)+1 FROM projectList WHERE frontend=?1))`,
  );
  const delist = db.query("DELETE FROM projectList WHERE frontend=? AND root=?");
  const allDetails = db.query<{ root: string; data: string }, [string]>(
    "SELECT root,data FROM projectDetails WHERE frontend=?",
  );
  // The ids of the projects whose folder moved, by where it is now.
  const moved = new Map<string, string>();
  for (const { root: id, data } of allDetails.all(owner)) {
    const { folder }: Details = JSON.parse(data);
    if (folder) moved.set(folder, id);
  }
  const idOf = (root: string) => moved.get(root) ?? root;
  const folder = (root: string) => basename(root) || root;
  const project = (id: string, { folder: root = id, ...details }: Details = {}): Project => ({
    id,
    root,
    ...details,
    name: details.name ?? folder(root),
  });
  const list = () =>
    listed
      .all(owner)
      .map((row) => project(row.root, row.details === null ? undefined : JSON.parse(row.details)));
  const find = (id: string) => list().find((item) => item.id === id);
  const open = () => list().filter((item) => !item.archived);

  // An older build may have saved a folder in the case it was typed in.
  const listedAt = (root: string) =>
    list().find((item) => {
      try {
        return realpathSync.native(item.root) === root;
      } catch {
        return false;
      }
    });
  const loadDetails = db.query<{ data: string }, [string, string]>(
    "SELECT data FROM projectDetails WHERE frontend=? AND root=?",
  );
  function settle(id: string, root: string) {
    const details: Details = JSON.parse(loadDetails.get(owner, id)?.data ?? "{}");
    if (details.folder) moved.delete(details.folder);
    // A project that was in this folder and is off the list lets go of it.
    const before = moved.get(root);
    if (before && before !== id) dropDetails.run(owner, before);
    moved.delete(root);
    if (root !== id) moved.set(root, id);
    const data = { ...details, folder: root === id ? undefined : root };
    saveDetails.run(owner, id, JSON.stringify(data));
  }

  // The saved rows as last read or written, so a save only touches the projects that changed.
  const written = new Map<string, string>();
  // The thread each project last had selected. It stays when a thread elsewhere is selected.
  const selectedIn = new Map<string, string>();
  function row(id: string) {
    const key = keyOf(id);
    const data = loadRow.get(key)?.data;
    if (data === undefined) {
      written.delete(key);
      return undefined;
    }
    written.set(key, data);
    const { threads, ...parsed }: LegacyRow = JSON.parse(data);
    if (parsed.current) selectedIn.set(key, parsed.current);
    // Builds before threads had rows of their own kept them in here.
    if (threads.length) {
      const rest = JSON.stringify({ ...parsed, threads: [] });
      db.transaction(() => {
        // Bun's transaction callback must return synchronously.
        syncResult(rows.adopt(key, id, threads));
        saveRow.run(key, rest);
      })();
      written.set(key, rest);
    }
    return parsed;
  }
  const loadProject = (id: string) => persist("projects.load", () => row(id));
  const threadsOf = Effect.fn("ProjectStore.threads")(function* (id: string) {
    const key = keyOf(id);
    if (!written.has(key)) yield* loadProject(id);
    return yield* rows.read(key, id);
  });
  const opened = () => persist("projects.open", open);

  // Builds with one project per window saved a State under each folder they opened. Those
  // folders become the project list, newest first, and their rows are read in place. This
  // runs once, so a folder that is missing or offline right now is listed too.
  const migrated: string[] = [];
  db.transaction(() => {
    if (loadShared.get(owner)) return;
    const rows = db
      .query<{ root: string; data: string }, []>("SELECT root,data FROM projects ORDER BY rowid DESC")
      .all();
    let shared: Shared = fresh;
    const installed = new Set<string>();
    const local = new Map<string, NonNullable<State["local"]>[number]>();
    for (const { root: key, data } of rows) {
      let root = key;
      if (frontend === undefined) {
        if (key.startsWith("[")) continue;
      } else {
        try {
          const parsed: unknown = JSON.parse(key);
          if (!Array.isArray(parsed) || parsed.length !== 2 || parsed[1] !== frontend) continue;
          root = String(parsed[0]);
        } catch {
          continue;
        }
      }
      if (!isAbsolute(root)) continue;
      const { threads: _, recovery: __, ...rest }: LegacyRow = JSON.parse(data);
      if (!migrated.length) shared = { ...rest, current: rest.current ?? null };
      for (const id of rest.installed ?? []) installed.add(id);
      for (const extension of rest.local ?? [])
        if (!local.has(extension.id)) local.set(extension.id, extension);
      enlist.run(owner, root);
      migrated.push(root);
    }
    saveShared.run(
      owner,
      JSON.stringify({
        ...shared,
        installed: [...installed],
        ...(local.size ? { local: [...local.values()] } : {}),
      }),
    );
  })();

  /** Changes what the user set on a listed project. */
  const update = (id: string, patch: ProjectPatch & { archived?: boolean; tracked?: string[] }) =>
    persist("projects.update", () => {
      const current = find(id);
      if (!current) return;
      const { id: _, root, ...kept } = current;
      const name = (patch.name ?? kept.name).trim();
      const details: Details = {
        ...kept,
        name: name && name !== folder(root) ? name : undefined,
        icon: patch.icon === undefined ? kept.icon : (patch.icon ?? undefined),
        pinned: (patch.pinned ?? kept.pinned) || undefined,
        archived: (patch.archived ?? kept.archived) || undefined,
        actions: patch.actions === undefined ? kept.actions : (patch.actions ?? undefined),
        tracked: patch.tracked ? (patch.tracked.length ? patch.tracked : undefined) : kept.tracked,
        folder: root === id ? undefined : root,
      };
      const data = JSON.stringify(details);
      if (data === "{}") dropDetails.run(owner, id);
      else saveDetails.run(owner, id, data);
      return project(id, JSON.parse(data));
    });
  const add = Effect.fn("ProjectStore.add")(function* (folder: string) {
    const root = yield* persist("projects.folder", () => existingFolder(folder));
    const id = yield* persist("projects.enlist", () => {
      const known = listedAt(root);
      let id = known?.id ?? idOf(root);
      // The project that was in this folder keeps its id, so a new one gets another.
      const taken = new Set(moved.values());
      if (!known && !moved.has(root)) for (let n = 2; taken.has(id); n++) id = root + "#" + n;
      if (!known) enlist.run(owner, id);
      if (!known && id !== root) settle(id, root);
      // Adding a folder asks for its threads, so an archived project comes back.
      return id;
    });
    return (yield* update(id, { archived: false }))!;
  });
  /** The project goes on in another folder, with its threads and settings. */
  const move = (id: string, root: string) =>
    persist("projects.move", () => {
      const other = listedAt(root);
      if (other?.id === id) throw Error("The project already uses this folder.");
      if (other) throw Error("This folder is the project " + other.name + ".");
      settle(id, root);
    });
  const remove = (id: string) => persist("projects.remove", () => delist.run(owner, id).changes > 0);

  const reset = () => Effect.map(rows.reset(), () => written.clear());
  return {
    scope: (root: string) => keyOf(idOf(root)),
    list: () => persist("projects.list", list),
    open: opened,
    migrated,
    find: (id: string) => persist("projects.find", () => find(id)),
    update,
    add,
    move,
    remove,
    /** The saved threads and unsaved editor text of one listed project, and its last selected thread. */
    saved: Effect.fn("ProjectStore.saved")(function* (target: Project) {
      const data = yield* loadProject(target.id);
      return {
        threads: (yield* rows.read(keyOf(target.id), target.id)).slice(),
        recovery: data?.recovery,
        current: data?.current ?? undefined,
      };
    }),
    /** The saved threads of one project. They are shared and never to be changed in place. */
    threads: ({ id }: Project) => threadsOf(id),
    /** A hidden project's recovery and the workbench state stay untouched by Archive. */
    writeArchived: Effect.fn("ProjectStore.writeArchived")(function* (id: string, threads: Thread[]) {
      const key = keyOf(id);
      const data = yield* loadProject(id);
      yield* rows.write(key, id, threads);
      if (data?.current && !threads.some((thread) => thread.id === data.current)) {
        const json = JSON.stringify({ ...data, threads: [], current: null });
        yield* persist("projects.clearSelection", () => saveRow.run(key, json));
        written.set(key, json);
        selectedIn.delete(key);
      }
    }),
    /** The tool calls of a finished turn that are kept apart from its thread. */
    steps: (turn: string) => persist("projects.steps", () => steps.read(turn)),
    /** The thread with all its tool calls. */
    whole: (thread: Thread) =>
      persist("projects.whole", (): Thread => ({
        ...thread,
        messages: thread.messages.map((message) => withSteps(message, steps.read)),
      })),
    /** Drops the tool calls of a deleted thread. */
    forgetSteps: Effect.fn("ProjectStore.forgetSteps")(function* (id: string, retained: Thread[] = []) {
      const others = [...retained];
      for (const item of yield* opened())
        others.push(...(yield* threadsOf(item.id)).filter((thread) => thread.id !== id));
      yield* persist("projects.forgetSteps", () => steps.forget(id, others));
    }),
    reset,
    /** Everything saved, of every frontend and of projects that are not listed. */
    texts: () =>
      persist("projects.texts", () =>
        db
          .query<{ data: string }, []>(
            "SELECT data FROM projects UNION ALL SELECT data FROM workbench UNION ALL SELECT data FROM threads",
          )
          .all()
          .map(({ data }) => data),
      ),
    /** The threads in it are shared and never to be changed in place. */
    read: Effect.fn("ProjectStore.read")(function* () {
      const shared = yield* persist("projects.readShared", (): Shared =>
        JSON.parse(loadShared.get(owner)!.data),
      );
      const threads: Thread[] = [];
      const recovery = { ...shared.recovery };
      for (const item of yield* opened()) {
        const data = yield* loadProject(item.id);
        threads.push(...(yield* rows.read(keyOf(item.id), item.id)));
        if (data?.recovery && Object.keys(data.recovery).length) recovery[item.root] = data.recovery;
      }
      return { ...shared, threads, recovery } satisfies State;
    }),
    /** Saves the state of the projects the workbench has loaded. Others keep their rows. */
    write: Effect.fn("ProjectStore.write")(function* (state: State, loaded: string[]) {
      const { threads, recovery = {}, ...shared } = state;
      const elsewhere = { ...recovery };
      for (const item of yield* opened()) {
        delete elsewhere[item.root];
        if (!loaded.includes(item.id)) continue;
        const key = keyOf(item.id);
        const mine = threads.filter((thread) => thread.project === item.id);
        const unsaved = Object.keys(recovery[item.root] ?? {}).length ? recovery[item.root] : undefined;
        yield* threadsOf(item.id);
        yield* rows.write(key, item.id, mine);
        if (!mine.length && !unsaved) {
          if (written.has(key)) {
            yield* persist("projects.drop", () => dropRow.run(key));
            written.delete(key);
          }
          continue;
        }
        const current =
          (
            mine.find((thread) => thread.id === state.current) ??
            mine.find((thread) => thread.id === selectedIn.get(key)) ??
            mine.at(0)
          )?.id ?? null;
        if (current) selectedIn.set(key, current);
        const data: ProjectRow = {
          threads: [],
          ...(unsaved ? { recovery: unsaved } : {}),
          current,
          installed: state.installed,
          theme: state.theme,
          fontSize: state.fontSize,
          wordWrap: state.wordWrap,
        };
        const json = yield* persist("projects.encode", () => JSON.stringify(data));
        if (written.get(key) === json) continue;
        yield* persist("projects.save", () => saveRow.run(key, json));
        written.set(key, json);
      }
      yield* persist("projects.saveShared", () => {
        const json = JSON.stringify({ ...shared, recovery: elsewhere });
        if (loadShared.get(owner)?.data !== json) saveShared.run(owner, json);
      });
    }),
  };
}

export const makeProjectStore = Effect.fn("ProjectStore.make")(function* (
  db: Database,
  frontend?: string,
) {
  const steps = yield* persist("projects.steps.prepare", () => stepStore(db));
  const rows = yield* makeThreadRows(db, steps);
  return yield* persist("projects.prepare", () => prepareProjects(db, steps, rows, frontend));
});

export class ProjectStore extends Context.Service<ProjectStore, ReturnType<typeof prepareProjects>>()(
  "w-code/ProjectStore",
) {
  static layer = (db: Database, frontend?: string) =>
    Layer.effect(ProjectStore, makeProjectStore(db, frontend));
}

export function projectStore(db: Database, frontend?: string) {
  const store = syncResult(makeProjectStore(db, frontend));
  return {
    effects: store,
    scope: store.scope,
    migrated: store.migrated,
    list: syncMethod(store.list),
    open: syncMethod(store.open),
    find: syncMethod(store.find),
    update: syncMethod(store.update),
    add: syncMethod(store.add),
    move: syncMethod(store.move),
    remove: syncMethod(store.remove),
    saved: syncMethod(store.saved),
    threads: (project: Project): readonly Thread[] => syncResult(store.threads(project)),
    steps: syncMethod(store.steps),
    whole: syncMethod(store.whole),
    forgetSteps: syncMethod(store.forgetSteps),
    reset: syncMethod(store.reset),
    texts: syncMethod(store.texts),
    read: (): State => syncResult(store.read()),
    write: syncMethod(store.write),
  };
}
