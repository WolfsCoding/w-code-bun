import { Context, Effect, Fiber, Layer, Option } from "effect";
import { Database } from "bun:sqlite";
import { open, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { createZstdDecompress } from "node:zlib";
import {
  logReaders,
  type DatabaseReader,
  type LineReader,
  type LogFolders,
  type LogState,
  type LogUsage,
} from "@w-code/agents/sessionLogs";
import { logAgents, type LogAgent } from "@w-code/agents/usageAgents";
import type { LoggedUsage, LogProgress } from "@w-code/contracts";

const CHUNK = 1024 * 1024;
/** How much is read between two saves. */
const STEP = 16 * CHUNK;
/** A longer line is an image or a tool's output, never usage. */
const LONGEST = 32 * CHUNK;
const GUARD = 64;
const QUARTER = 15 * 60000;

type File = { path: string; provider: LogAgent; size: number; modified: number };
type Saved = { size: number; modified: number; offset: number; guard: string; state: string };
type Position = Omit<Saved, "state"> & { state: LogState };
type Span = { thread: string; start: number; end: number; counted: number };

const numeric = (key: string) => new Bun.CryptoHasher("sha1").update(key).digest().readBigInt64LE(0);

/**
 * The usage in the logs the CLIs keep of their sessions, in W Code or outside of it. The logs are
 * only read, in steps, and a file goes on where the last read of it ended. What was read stays
 * when a CLI deletes its log.
 */
export function sessionLogs(db: Database, folders: LogFolders | (() => LogFolders)) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS logFiles(
      path TEXT PRIMARY KEY, size INTEGER NOT NULL, modified REAL NOT NULL,
      offset INTEGER NOT NULL, guard TEXT NOT NULL, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS logSessions(
      id INTEGER PRIMARY KEY, provider TEXT NOT NULL, session TEXT NOT NULL,
      folder TEXT NOT NULL, parent TEXT, UNIQUE(provider,session));
    CREATE TABLE IF NOT EXISTS logUsage(
      key INTEGER PRIMARY KEY, session INTEGER NOT NULL, model TEXT NOT NULL, time INTEGER NOT NULL,
      input INTEGER NOT NULL, output INTEGER NOT NULL, cachedInput INTEGER NOT NULL,
      cacheWrite INTEGER NOT NULL, reasoning INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS logUsageSession ON logUsage(session);
  `);
  const savedFile = db.query<Saved, [string]>(
    "SELECT size,modified,offset,guard,state FROM logFiles WHERE path=?",
  );
  const saveFile = db.query("INSERT OR REPLACE INTO logFiles VALUES(?,?,?,?,?,?)");
  const addSession = db.query<{ id: number }, [string, string, string, string | null]>(
    `INSERT INTO logSessions(provider,session,folder,parent) VALUES(?,?,?,?)
      ON CONFLICT DO UPDATE SET folder=CASE folder WHEN '' THEN excluded.folder ELSE folder END
      RETURNING id`,
  );
  // A message is written several times while it grows, and copied into forks and moved files.
  const addUsage = db.query(
    `INSERT INTO logUsage VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET
      time=min(time,excluded.time), input=max(input,excluded.input),
      output=max(output,excluded.output), cachedInput=max(cachedInput,excluded.cachedInput),
      cacheWrite=max(cacheWrite,excluded.cacheWrite), reasoning=max(reasoning,excluded.reasoning)`,
  );
  const moveUsage = db.query("UPDATE logUsage SET session=? WHERE key=?");
  const own = db.query<{ provider: string; session: string }, []>(
    "SELECT DISTINCT provider,session FROM turnSessions WHERE frontend=''",
  );

  const stop = new AbortController();
  let progress: LogProgress = { read: 0, total: 0, failed: 0 };
  let reading: Fiber.Fiber<void, Error> | undefined;

  async function list() {
    const files: File[] = [];
    let failed = 0;
    const known = typeof folders === "function" ? folders() : folders;
    for (const provider of logAgents)
      for (const folder of known[provider] ?? []) {
        stop.signal.throwIfAborted();
        const root = await realpath(folder).catch(() => undefined);
        if (!root) continue;
        const reader = logReaders[provider];
        const names = new Bun.Glob(reader.files).scan({ cwd: root, dot: true });
        try {
          for await (const name of names) {
            if (stop.signal.aborted) break;
            const path = join(root, name);
            const found = await stat(path).catch(() => undefined);
            if (!found?.isFile()) continue;
            // What a database got last can still be in the file next to it. SQLite makes an
            // empty one for every reader.
            const wal = "read" in reader ? await stat(path + "-wal").catch(() => undefined) : undefined;
            files.push({
              path,
              provider,
              size: found.size + (wal?.size ?? 0),
              modified: Math.max(found.mtimeMs, wal?.size ? wal.mtimeMs : 0),
            });
          }
        } catch {
          failed++;
        }
      }
    return { files, failed };
  }

  // Everything found since the last save goes in together with how far each file was read, so a
  // read that is cut short goes on from there and counts nothing twice.
  let found: { provider: LogAgent; usage: LogUsage }[] = [];
  let positions = new Map<string, Position>();
  let unsaved = 0;
  const flush = db.transaction((mine: Set<string>) => {
    const ids = new Map<string, number>();
    for (const { provider, usage: entry } of found) {
      const name = provider + ":" + entry.session;
      let id = ids.get(name);
      if (id === undefined) {
        id = addSession.get(provider, entry.session, entry.folder, entry.parent ?? null)!.id;
        ids.set(name, id);
      }
      const key = numeric(entry.key);
      const { input, output, cachedInput = 0, cacheWrite = 0, reasoning = 0 } = entry.usage;
      addUsage.run(key, id, entry.model, entry.time, input, output, cachedInput, cacheWrite, reasoning);
      // Of a message and its copy in a fork, the one in the app's own session decides.
      if (mine.has(name)) moveUsage.run(id, key);
    }
    for (const [path, at] of positions)
      saveFile.run(path, at.size, at.modified, at.offset, at.guard, JSON.stringify(at.state));
  });
  function save(mine: Set<string>) {
    flush(mine);
    found = [];
    positions = new Map();
    unsaved = 0;
  }

  async function* chunks(file: Awaited<ReturnType<typeof open>>, path: string, start: number) {
    if (path.endsWith(".zst")) {
      yield* file.createReadStream({ autoClose: false }).pipe(createZstdDecompress());
      return;
    }
    const buffer = Buffer.allocUnsafe(CHUNK);
    for (let at = start; ;) {
      const { bytesRead } = await file.read(buffer, 0, CHUNK, at);
      if (!bytesRead) return;
      at += bytesRead;
      yield buffer.subarray(0, bytesRead);
    }
  }

  const read = (file: File, mine: Set<string>) => {
    stop.signal.throwIfAborted();
    const reader = logReaders[file.provider];
    return "read" in reader ? readDatabase(file, reader) : readLines(file, reader, mine);
  };
  async function readDatabase({ path, provider, size, modified }: File, reader: DatabaseReader) {
    const before = savedFile.get(path);
    const state: LogState = before ? JSON.parse(before.state) : {};
    const usages: typeof found = [];
    const log = new Database(path, { readonly: true });
    try {
      log.run("PRAGMA busy_timeout=100");
      let since = performance.now();
      for (const usage of reader.read(log, { path, modified }, state)) {
        if (usage) usages.push({ provider, usage });
        if (performance.now() - since < 10) continue;
        await new Promise((resolve) => setImmediate(resolve));
        stop.signal.throwIfAborted();
        since = performance.now();
      }
    } finally {
      log.close();
    }
    found = found.concat(usages);
    progress.read += size;
    positions.set(path, { size, modified, offset: 0, guard: "", state });
  }
  async function readLines(
    { path, provider, size, modified }: File,
    reader: LineReader,
    mine: Set<string>,
  ) {
    const packed = path.endsWith(".zst");
    const markers = reader.markers.map((marker) => Buffer.from(marker));
    const file = await open(path, "r");
    try {
      stop.signal.throwIfAborted();
      async function guardAt(offset: number) {
        const length = Math.min(GUARD, offset);
        const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, offset - length);
        return bytesRead === length ? buffer.toString("base64") : "";
      }
      const before = savedFile.get(path);
      const resumed =
        !packed &&
        !!before?.offset &&
        size >= before.offset &&
        (await guardAt(before.offset)) === before.guard;
      const state: LogState = resumed ? JSON.parse(before.state) : {};
      let offset = resumed ? before.offset : 0;
      progress.read += offset;
      let seen = offset;
      let held: Buffer[] = [];
      let length = 0;
      function line(bytes: Buffer, into: LogState) {
        if (!markers.some((marker) => bytes.includes(marker))) return;
        let value: unknown;
        try {
          value = JSON.parse(bytes.toString());
        } catch {
          return;
        }
        for (const usage of reader.line(value, into)) found.push({ provider, usage });
      }
      for await (const chunk of chunks(file, path, offset) as AsyncIterable<Buffer>) {
        stop.signal.throwIfAborted();
        let start = 0;
        for (;;) {
          const end = chunk.indexOf(10, start);
          if (end < 0) break;
          const piece = chunk.subarray(start, end);
          if (length + piece.length <= LONGEST)
            line(held.length ? Buffer.concat([...held, piece]) : piece, state);
          held = [];
          length = 0;
          start = end + 1;
          offset = seen + start;
        }
        // The next read overwrites the chunk.
        const rest = chunk.subarray(start);
        length += rest.length;
        if (length > LONGEST) held = [];
        else if (rest.length) held.push(Buffer.from(rest));
        seen += chunk.length;
        if (packed) continue;
        progress.read += chunk.length;
        unsaved += chunk.length;
        if (unsaved >= STEP) {
          const guard = await guardAt(offset);
          stop.signal.throwIfAborted();
          // Not its size yet: the next read has to come back to this file.
          positions.set(path, { size: -1, modified, offset, guard, state });
          save(mine);
        }
      }
      // A line without its end can still grow, so it is read again next time.
      if (held.length) line(Buffer.concat(held), structuredClone(state));
      if (packed) progress.read += size;
      const guard = packed ? "" : await guardAt(offset);
      stop.signal.throwIfAborted();
      positions.set(path, { size, modified, offset: packed ? 0 : offset, guard, state });
    } finally {
      await file.close();
    }
  }

  const readAll = Effect.fn("SessionLogs.scan")(function* () {
    const { files, failed } = yield* Effect.tryPromise({
      try: list,
      catch: (cause) => (cause instanceof Error ? cause : Error(String(cause))),
    });
    if (stop.signal.aborted) return yield* Effect.fail(stop.signal.reason as Error);
    const changed = files.filter(({ path, size, modified }) => {
      const before = savedFile.get(path);
      return before?.size !== size || before.modified !== modified;
    });
    progress = { read: 0, total: changed.reduce((sum, file) => sum + file.size, 0), failed };
    const mine = new Set(own.all().map(({ provider, session }) => provider + ":" + session));
    // Each file advances the same transactional checkpoint, so process them in order.
    yield* Effect.forEach(
      changed,
      (file) =>
        Effect.tryPromise(() => read(file, mine)).pipe(
          Effect.catch(() => {
            if (stop.signal.aborted) return Effect.fail(stop.signal.reason as Error);
            progress.failed++;
            return Effect.void;
          }),
        ),
      { discard: true },
    );
    if (stop.signal.aborted) return yield* Effect.fail(stop.signal.reason as Error);
    save(mine);
    claimOldTurns(db);
  });

  /** Each poll waits independently. Its timeout never interrupts the shared scan. */
  const readEffect = Effect.fn("SessionLogs.read")(function* (wait: number) {
    if (stop.signal.aborted) return yield* Effect.fail(stop.signal.reason as Error);
    // The scan belongs to this service and survives interruption of the first caller.
    const scan = reading ?? Effect.runFork(readAll());
    if (!reading) {
      reading = scan;
      scan.addObserver(() => {
        if (reading === scan) reading = undefined;
      });
    }
    const done = yield* Fiber.join(scan).pipe(Effect.timeoutOption(wait));
    return { ...progress, done: Option.isSome(done) };
  });
  const usageEffect = loggedUsage(db, stop.signal);
  const close = () => stop.abort();
  return {
    readEffect,
    usageEffect,
    read: (wait: number) => Effect.runPromise(readEffect(wait)),
    usage: () => Effect.runPromise(usageEffect),
    /** Forgets what was read. The next read takes in every log that still exists. */
    forget() {
      if (reading) throw Error("Session logs are being read. Try again in a moment.");
      db.transaction(() => {
        for (const table of ["logUsage", "logSessions", "logFiles"]) db.run("DELETE FROM " + table);
      })();
    },
    close,
    shutdown: Effect.suspend(() => {
      close();
      // A stalled filesystem must not keep the host alive. Late reads check stop before using db.
      return reading
        ? Fiber.await(reading).pipe(Effect.timeoutOption(3000), Effect.asVoid)
        : Effect.void;
    }),
  };
}

export class SessionLogs extends Context.Service<SessionLogs, ReturnType<typeof sessionLogs>>()(
  "w-code/SessionLogs",
) {}
export const sessionLogsLayer = (...args: Parameters<typeof sessionLogs>) =>
  Layer.effect(
    SessionLogs,
    Effect.acquireRelease(
      Effect.sync(() => sessionLogs(...args)),
      (logs) => logs.shutdown,
    ),
  );

type Row = LoggedUsage["rows"][number];
const sums = ["input", "output", "cachedInput", "cacheWrite", "reasoning"] as const;

/**
 * What the logs hold and the ledger of the workbench does not, in quarters of an hour. A Claude
 * turn in the ledger covers its session while it ran. A Codex turn there holds everything the
 * session used up to its end, as Codex reports totals. What a stopped turn used is in no ledger,
 * so it is listed with its thread.
 */
const loggedUsage = Effect.fn("SessionLogs.usage")(function* (db: Database, signal: AbortSignal) {
  if (signal.aborted) return yield* Effect.fail(signal.reason as Error);
  const spans = new Map<string, Span[]>();
  for (const { provider, session, ...span } of db
    .query<Span & { provider: string; session: string }, []>(
      `SELECT provider,session,thread,start,coalesce(end,9e15) AS end,counted FROM turnSessions
        WHERE frontend='' ORDER BY start`,
    )
    .all()) {
    const key = provider + ":" + session;
    if (!spans.has(key)) spans.set(key, []);
    spans.get(key)!.push(span);
  }
  const all = db
    .query<LoggedUsage["sessions"][number] & { row: number; parent: string | null }, []>(
      "SELECT id AS row,provider,session AS id,folder,parent FROM logSessions ORDER BY id",
    )
    .all();
  const rows: Row[] = [];
  const grouped = db.query<Row, [number, number]>(
    `SELECT ? AS session,model,time/${QUARTER}*${QUARTER} AS time,sum(input) AS input,
      sum(output) AS output,sum(cachedInput) AS cachedInput,sum(cacheWrite) AS cacheWrite,
      sum(reasoning) AS reasoning FROM logUsage WHERE session=? GROUP BY 2,3`,
  );
  const single = db.query<Row, [number, number]>(
    `SELECT ? AS session,model,time,input,output,cachedInput,cacheWrite,reasoning
      FROM logUsage WHERE session=?`,
  );
  let since = performance.now();
  for (const [index, { row: id, provider, id: session, parent }] of all.entries()) {
    if (performance.now() - since > 10) {
      yield* Effect.yieldNow;
      if (signal.aborted) return yield* Effect.fail(signal.reason as Error);
      since = performance.now();
    }
    const own = spans.get(provider + ":" + session) ?? [];
    const started = (parent && spans.get(provider + ":" + parent)) || [];
    if (!own.length && !started.length) {
      rows.push(...grouped.all(index, id));
      continue;
    }
    const covered =
      provider === "codex"
        ? Math.max(0, ...own.filter((span) => span.counted).map((span) => span.end))
        : 0;
    const groups = new Map<string, Row>();
    for (const entry of single.all(index, id)) {
      if (entry.time <= covered) continue;
      const within = (span: Span) => span.start <= entry.time && entry.time <= span.end;
      const span = own.findLast(within);
      if (span?.counted) continue;
      // A subagent has a session of its own, which its parent's total leaves out.
      const thread = (span ?? started.findLast(within))?.thread;
      const time = Math.floor(entry.time / QUARTER) * QUARTER;
      const key = [entry.model, time, thread].join("\n");
      const group = groups.get(key);
      if (group) for (const part of sums) group[part] = (group[part] ?? 0) + (entry[part] ?? 0);
      else groups.set(key, { ...entry, time, ...(thread && { thread }) });
    }
    rows.push(...groups.values());
  }
  return { sessions: all.map(({ id, provider, folder }) => ({ id, provider, folder })), rows };
});

/**
 * Turns recorded before their sessions were, whose thread is deleted, are found in the logs by
 * what they used: the requests that ended with the turn add up to exactly its input. One pass
 * after the first full read settles them all.
 */
function claimOldTurns(db: Database) {
  const turns = db
    .query<{ thread: string; turn: string; time: number; input: number; output: number }, []>(
      `SELECT thread,turn,time,input,output FROM turnUsage u WHERE frontend='' AND provider='claude'
        AND NOT EXISTS (SELECT 1 FROM turnSessions s
          WHERE s.frontend='' AND s.thread=u.thread AND s.turn=u.turn) ORDER BY time`,
    )
    .all();
  if (!turns.length) return;
  const claim = db.query("INSERT INTO turnSessions VALUES('',?,?,'claude',?,?,?,1)");
  const requests = db.query<
    { name: string; time: number; input: number; output: number; fresh: number },
    [number, number]
  >(
    `SELECT s.session AS name,time,input,output,input-cachedInput-cacheWrite AS fresh
      FROM logUsage JOIN logSessions s ON s.id=logUsage.session
      WHERE provider='claude' AND time BETWEEN ? AND ? ORDER BY time DESC`,
  );
  const DAY = 24 * 3600000;
  db.transaction(() => {
    db.run("CREATE INDEX logUsageTime ON logUsage(time)");
    for (const { thread, turn, time, input, output } of turns) {
      const sessions = new Map<string, { input: number; fresh: number; output: number; last: number }>();
      let match: { session: string; start: number } | undefined;
      for (const request of requests.all(time - DAY, time)) {
        const sum = sessions.get(request.name) ?? { input: 0, fresh: 0, output: 0, last: request.time };
        sum.input += request.input;
        sum.fresh += request.fresh;
        sum.output += request.output;
        sessions.set(request.name, sum);
        // The result comes right after the last request. Early builds left out the cached input.
        if (
          time - sum.last < 2 * 60000 &&
          (sum.input === input || (sum.fresh === input && sum.output === output))
        ) {
          match = { session: request.name, start: request.time };
          break;
        }
      }
      claim.run(thread, turn, match?.session ?? "", match?.start ?? time, time);
    }
    db.run("DROP INDEX logUsageTime");
  })();
}
