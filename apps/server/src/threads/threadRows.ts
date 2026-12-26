import { Context, Effect, Layer } from "effect";
import { persist, syncMethod, syncResult } from "./persistence";
import type { Database } from "bun:sqlite";
import type { ToolStep } from "@w-code/agents";
import type { Message, Thread } from "@w-code/contracts";
import { sentDuring } from "@w-code/contracts/sent";

/** A finished turn whose tool calls can leave its message. Attached files must stay named in there. */
const isDone = ({ turnId, finishedAt, steps }: Message) =>
  !!turnId &&
  finishedAt !== undefined &&
  !!steps?.length &&
  !steps.some((step) => step.asked?.some(({ files }) => files?.length));

export function createThreadTables(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS threads(
      project TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(project,id));
    CREATE TABLE IF NOT EXISTS turnSteps(turn TEXT PRIMARY KEY, thread TEXT NOT NULL, steps BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS stepsOfThread ON turnSteps(thread);
  `);
}

/**
 * Keeps the tool calls of finished turns beside their thread. They are most of what a thread
 * weighs, and only an open one shows them.
 */
export function stepStore(db: Database) {
  createThreadTables(db);
  const save = db.query("INSERT OR REPLACE INTO turnSteps VALUES(?,?,?)");
  const load = db.query<{ steps: Uint8Array<ArrayBuffer> }, [string]>(
    "SELECT steps FROM turnSteps WHERE turn=?",
  );
  const turnsOf = db.query<{ turn: string }, [string]>("SELECT turn FROM turnSteps WHERE thread=?");
  const pass = db.query("UPDATE turnSteps SET thread=? WHERE turn=?");
  const drop = db.query("DELETE FROM turnSteps WHERE turn=?");
  return {
    /** The thread without the tool calls of its finished turns, or the same one when it has none. */
    setApart(thread: Thread): Thread {
      if (!thread.messages.some(isDone)) return thread;
      const messages = thread.messages.map((message) => {
        if (!isDone(message)) return message;
        const { steps = [], ...rest } = message;
        save.run(message.turnId!, thread.id, Bun.zstdCompressSync(JSON.stringify(steps)));
        const sent = sentDuring(steps);
        return { ...rest, stepCount: steps.length, ...(sent.length ? { sent } : {}) };
      });
      return { ...thread, messages };
    },
    read(turn: string): ToolStep[] | undefined {
      const row = load.get(turn);
      return row ? JSON.parse(Bun.zstdDecompressSync(row.steps).toString()) : undefined;
    },
    /** A thread is deleted. Turns that a fork of it still shows go to that one. */
    forget(id: string, others: Thread[]) {
      const heirs = new Map(
        others.flatMap((thread) =>
          thread.messages.flatMap(({ turnId, stepCount }) =>
            turnId && stepCount ? [[turnId, thread.id] as const] : [],
          ),
        ),
      );
      for (const { turn } of turnsOf.all(id)) {
        const heir = heirs.get(turn);
        if (heir) pass.run(heir, turn);
        else drop.run(turn);
      }
    },
  };
}

type Rows = {
  positions: Map<string, number>;
  /** In their order. */
  threads: Thread[];
};

/** One row per thread, by the key of its project. Only the threads that changed are written. */
function prepareThreadRows(db: Database, { setApart }: Pick<ReturnType<typeof stepStore>, "setApart">) {
  const load = db.query<{ position: number; data: string }, [string]>(
    "SELECT position,data FROM threads WHERE project=? ORDER BY position",
  );
  const save = db.query("INSERT OR REPLACE INTO threads VALUES(?,?,?,?)");
  const drop = db.query("DELETE FROM threads WHERE project=? AND id=?");
  // The rows as last read or written. No other process works on the database.
  const held = new Map<string, Rows>();

  const put = (key: string, thread: Thread, position: number) =>
    save.run(key, thread.id, position, JSON.stringify(thread));
  function rowsOf(key: string, project: string) {
    const known = held.get(key);
    if (known) return known;
    const rows: Rows = { positions: new Map(), threads: [] };
    db.transaction(() => {
      for (const { position, data } of load.all(key)) {
        const saved: Thread = { ...JSON.parse(data), project };
        const thread = setApart(saved);
        if (thread !== saved) put(key, thread, position);
        rows.positions.set(thread.id, position);
        rows.threads.push(thread);
      }
    })();
    held.set(key, rows);
    return rows;
  }
  function write(key: string, rows: Rows, wanted: Thread[]) {
    // Never mutate cached positions while SQLite can still reject the write.
    const { threads } = rows;
    const positions = new Map(rows.positions);
    const before = new Map(threads.map((thread) => [thread.id, thread]));
    const places = [...positions.values()];
    // New threads are listed first, unless they come after ones that are known.
    const known = wanted.findIndex(({ id }) => before.has(id));
    let first = Math.min(0, ...places) - Math.max(0, known);
    let last = Math.max(0, ...places);
    const next = wanted.map((thread, at) => {
      const old = before.get(thread.id);
      before.delete(thread.id);
      if (old && (old === thread || Bun.deepEquals(old, thread))) return old;
      const position = positions.get(thread.id) ?? (at < known ? first++ : ++last);
      put(key, thread, position);
      positions.set(thread.id, position);
      return thread;
    });
    for (const id of before.keys()) {
      drop.run(key, id);
      positions.delete(id);
    }
    next.sort((a, b) => positions.get(a.id)! - positions.get(b.id)!);
    return { positions, threads: next };
  }
  const loadRows = (key: string, project: string) => persist("threads.load", () => rowsOf(key, project));
  const saveRows = (key: string, rows: Rows, wanted: Thread[]) =>
    persist("threads.write", () => {
      const next = db.transaction(() => write(key, rows, wanted))();
      held.set(key, next);
    });
  return {
    /** The threads of a project. They are shared and never to be changed in place. */
    read: (key: string, project: string) => Effect.map(loadRows(key, project), (rows) => rows.threads),
    /** Makes these the threads of the project. */
    write: (key: string, project: string, wanted: Thread[]) =>
      Effect.flatMap(loadRows(key, project), (rows) => saveRows(key, rows, wanted)),
    /** Takes over threads that an older build left in the row of their project. */
    adopt(key: string, project: string, saved: Omit<Thread, "project">[]) {
      return Effect.gen(function* () {
        const own = yield* persist(
          "threads.adopt",
          () => new Map(saved.map((thread) => [thread.id, setApart({ ...thread, project })])),
        );
        const rows = yield* loadRows(key, project);
        const kept = rows.threads.filter(({ id }) => !own.has(id));
        yield* saveRows(key, rows, [...kept, ...own.values()]);
      });
    },
    reset: () => Effect.sync(() => held.clear()),
  };
}

export const makeThreadRows = (...args: Parameters<typeof prepareThreadRows>) =>
  persist("threads.prepare", () => prepareThreadRows(...args));

export class ThreadRows extends Context.Service<ThreadRows, ReturnType<typeof prepareThreadRows>>()(
  "w-code/ThreadRows",
) {
  static layer = (...args: Parameters<typeof prepareThreadRows>) =>
    Layer.effect(ThreadRows, makeThreadRows(...args));
}

export function threadRows(...args: Parameters<typeof prepareThreadRows>) {
  const rows = syncResult(makeThreadRows(...args));
  return {
    read: syncMethod(rows.read),
    write: syncMethod(rows.write),
    adopt: syncMethod(rows.adopt),
    reset: syncMethod(rows.reset),
  };
}
