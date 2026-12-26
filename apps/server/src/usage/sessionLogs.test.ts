import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { Effect, Fiber } from "effect";
import { appendFile, mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claudeMessage,
  codex,
  lines,
  logTotals,
  sessionLogsAt,
} from "@w-code/agents/fixtures/session-logs";
import type { LogFolders } from "@w-code/agents/sessionLogs";
import type { LoggedUsage } from "@w-code/contracts";
import { startHost, type HostOptions } from "..";
import { SessionLogs, sessionLogs, sessionLogsLayer } from "./sessionLogs";
import { usageLedger } from "./usage";

const now = Date.now();
const assets = join(import.meta.dir, "../../../../examples/frontend");
let root: string;
let orbit: string;
let db: Database;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "wcb-test-"));
  orbit = join(root, "orbit");
  db = new Database(join(root, "state.sqlite"));
});
afterEach(async () => {
  db.close();
  await rm(root, { recursive: true, force: true });
});
const total = (logged: LoggedUsage, where: (row: LoggedUsage["rows"][number]) => unknown = () => true) =>
  logged.rows.filter(where).reduce((sum, row) => sum + row.input + row.output, 0);
/** Logs of a single Claude project folder that a test fills itself. */
async function empty() {
  const folder = join(root, "projects");
  await mkdir(folder, { recursive: true });
  return { claude: [folder], file: join(folder, "s.jsonl") } satisfies LogFolders & { file: string };
}
async function finish(logs: ReturnType<typeof sessionLogs>) {
  let progress;
  do progress = await logs.read(60000);
  while (!progress.done);
  return progress;
}

test("the logs add up to what the fixture's numbers do by hand, in every part", async () => {
  const folders = await sessionLogsAt(root, orbit, now);
  usageLedger(db);
  const logs = sessionLogs(db, folders);
  expect(await finish(logs)).toMatchObject({ failed: 0, done: true });
  const logged = await logs.usage();
  const provider = (row: { session: number }) => logged.sessions[row.session].provider;
  expect(total(logged, (row) => provider(row) === "claude")).toBe(logTotals.claude);
  expect(total(logged, (row) => provider(row) === "codex")).toBe(logTotals.codex);
  expect(total(logged)).toBe(logTotals.all);
  const sum = (part: "cachedInput" | "cacheWrite" | "reasoning") =>
    logged.rows.reduce((all, row) => all + (row[part] ?? 0), 0);
  // 1000 + 1100 + 1200 and 400 + 1000. 100. 20 and 40 + 50.
  expect([sum("cachedInput"), sum("cacheWrite"), sum("reasoning")]).toEqual([4700, 100, 110]);
  expect(total(logged, (row) => row.model === "claude-advisor")).toBe(240);
  expect(total(logged, (row) => row.model === "claude-small")).toBe(360);
  expect(new Set(logged.sessions.map((session) => session.id))).toEqual(
    new Set(["term-1", "term-2", "cx-1", "cx-2", "cx-3"]),
  );
  expect(logged.sessions.find((session) => session.id === "cx-1")?.folder).toBe(orbit);
});

test("interrupting one usage poll leaves the shared scan available to the next poll", async () => {
  const folders = await empty();
  await Bun.write(folders.file, lines(claudeMessage("s", orbit, now, "1", { fresh: 10, output: 1 })));
  usageLedger(db);
  let scans = 0;
  const layer = sessionLogsLayer(db, () => {
    scans++;
    return folders;
  });
  const read = Effect.gen(function* () {
    const logs = yield* SessionLogs;
    const first = yield* Effect.forkChild(logs.readEffect(60000), { startImmediately: true });
    const next = yield* Effect.forkChild(logs.readEffect(60000), { startImmediately: true });
    yield* Fiber.interrupt(first);
    expect(yield* Fiber.join(next)).toMatchObject({ failed: 0, done: true });
    expect(total(yield* logs.usageEffect)).toBe(11);
    return logs;
  });
  const closed = await Effect.runPromise(read.pipe(Effect.provide(layer)));
  expect(scans).toBe(1);
  await expect(closed.read(0)).rejects.toThrow();
  expect(scans).toBe(1);
});

test("logs are only read, and a second read only takes in what was added", async () => {
  const folders = await empty();
  const first = claudeMessage("s", orbit, now, "1", { fresh: 10, output: 1 });
  const second = JSON.stringify(claudeMessage("s", orbit, now, "2", { fresh: 100, output: 1 }));
  // The CLI is in the middle of writing the second line.
  await Bun.write(folders.file, lines(first) + second.slice(0, 80));
  usageLedger(db);
  const logs = sessionLogs(db, folders);
  await finish(logs);
  expect(total(await logs.usage())).toBe(11);
  const before = await stat(folders.file);
  await appendFile(folders.file, second.slice(80));
  await finish(logs);
  expect(total(await logs.usage())).toBe(112);
  await appendFile(
    folders.file,
    "\n" + lines(claudeMessage("s", orbit, now, "3", { fresh: 1000, output: 1 })),
  );
  const { read, total: size } = await finish(logs);
  expect(read).toBe(size);
  expect(total(await logs.usage())).toBe(1113);
  // Nothing changed, so nothing is read. A new host goes on from there too.
  expect(await finish(sessionLogs(db, folders))).toMatchObject({ read: 0, total: 0 });
  expect((await stat(folders.file)).birthtimeMs).toBe(before.birthtimeMs);
  expect(await readdir(folders.claude[0])).toEqual(["s.jsonl"]);
  // What was read outlives the log, and a rewritten log is read from its start.
  await Bun.write(folders.file, lines(claudeMessage("s", orbit, now, "4", { fresh: 5, output: 5 })));
  await finish(logs);
  expect(total(await logs.usage())).toBe(1123);
  await rm(folders.file);
  await finish(logs);
  expect(total(await logs.usage())).toBe(1123);
  logs.forget();
  await finish(logs);
  expect(await logs.usage()).toEqual({ sessions: [], rows: [] });
});

test("Codex goes on from its last total after a new start, in packed logs as well", async () => {
  const folder = join(root, "sessions");
  await mkdir(folder);
  const file = join(folder, "a.jsonl");
  await Bun.write(
    file,
    lines(codex.meta("a", orbit, now), codex.turn(now), codex.total(now + 1, [100, 10], [100, 10])),
  );
  await Bun.write(
    join(folder, "b.jsonl.zst"),
    Bun.zstdCompressSync(
      lines(codex.meta("b", orbit, now), codex.turn(now), codex.total(now + 1, [7000, 1], [7000, 1])),
    ),
  );
  usageLedger(db);
  const folders = { claude: [], codex: [folder] };
  await finish(sessionLogs(db, folders));
  // The request before this one was never reported alone, only in the total.
  await appendFile(file, lines(codex.total(now + 2, [400, 40], [200, 20])));
  const logs = sessionLogs(db, folders);
  await finish(logs);
  const logged = await logs.usage();
  expect(total(logged, (row) => logged.sessions[row.session].id === "a")).toBe(440);
  expect(total(logged)).toBe(7441);
  expect(logged.rows.every((row) => row.model === "gpt-test")).toBe(true);
});

test("a Claude turn of the app is left out, and the same session in a terminal is not", async () => {
  const folders = await empty();
  const ledger = usageLedger(db);
  const turn = { thread: "t", turn: "one", provider: "claude", model: "claude-test-1" } as const;
  const start = Date.now();
  ledger.enter(turn, "s", start);
  const mine = claudeMessage("s", orbit, start, "app", { fresh: 100, output: 1 });
  const copy = claudeMessage("a-fork", orbit, start, "app", { fresh: 100, output: 1 });
  await Bun.write(
    folders.file,
    lines(mine, claudeMessage("s", orbit, start + 3600000, "terminal", { fresh: 1000, output: 1 })),
  );
  // Read first, so the app's own message is seen as the fork's before it is seen as the app's.
  await Bun.write(join(folders.claude[0], "a.jsonl"), lines(copy));
  const logs = sessionLogs(db, folders);
  // While the turn runs its usage is known from the log alone.
  await finish(logs);
  expect(total(await logs.usage(), (row) => row.thread === "t")).toBe(101 + 1001);
  ledger.record({ ...turn, time: Date.now() }, { input: 100, output: 1 });
  ledger.leave(turn);
  const logged = await logs.usage();
  expect(total(logged)).toBe(1001);
  expect(logged.rows[0].thread).toBeUndefined();
});

test("a stopped turn's usage belongs to its thread until a later Codex total holds it", async () => {
  const folder = join(root, "sessions");
  await mkdir(folder);
  const ledger = usageLedger(db);
  const start = Date.now();
  const turn = (id: string) => ({ thread: "t", turn: id, provider: "codex", model: "" }) as const;
  ledger.enter(turn("one"), "s", start);
  const file = join(folder, "a.jsonl");
  await Bun.write(
    file,
    lines(codex.meta("s", orbit, start), codex.turn(start), codex.total(start, [100, 10], [100, 10])),
  );
  await Bun.write(
    join(folder, "b.jsonl"),
    lines(
      codex.meta("child", orbit, start - 5000, {
        source: { subagent: { thread_spawn: { parent_thread_id: "s" } } },
      }),
      codex.turn(start),
      codex.request(start, "r", [30, 3]),
    ),
  );
  ledger.leave(turn("one"));
  const logs = sessionLogs(db, { claude: [], codex: [folder] });
  await finish(logs);
  expect(total(await logs.usage(), (row) => row.thread === "t")).toBe(143);
  ledger.enter(turn("two"), "s", Date.now());
  const usage = { input: 300, output: 30 };
  ledger.record({ ...turn("two"), time: Date.now() }, ledger.spent("s", usage), {
    session: "s",
    total: usage,
  });
  ledger.leave(turn("two"));
  expect(total(await logs.usage())).toBe(33);
  expect((await logs.usage()).rows).toMatchObject([{ thread: "t", input: 30 }]);
});

test("turns of deleted threads from before sessions were kept are found by their tokens", async () => {
  const folders = await empty();
  const ledger = usageLedger(db);
  const start = now - 5 * 60000;
  ledger.record(
    { thread: "gone", turn: "one", provider: "claude", model: "claude-test-1", time: now },
    { input: 1500, output: 9, cachedInput: 1000 },
  );
  await Bun.write(
    folders.file,
    lines(
      claudeMessage("s", orbit, start - 1000, "0", { fresh: 77, output: 1 }),
      claudeMessage("s", orbit, start, "1", { fresh: 200, read: 300, output: 4 }),
      claudeMessage("s", orbit, now - 500, "2", { fresh: 300, read: 700, output: 5 }),
      claudeMessage("other", orbit, now - 400, "3", { fresh: 1, output: 1 }),
    ),
  );
  const logs = sessionLogs(db, folders);
  await finish(logs);
  expect(total(await logs.usage())).toBe(78 + 2);
});

test("the host counts no logs while the setting is off or its runs are made up", async () => {
  const folders = await sessionLogsAt(root, orbit, now);
  const run = async () => {};
  const started = async (options: Partial<HostOptions>) => {
    const host = startHost({ database: join(root, "host.sqlite"), assets, run, ...options });
    async function api<T>(name: string, args: unknown[] = []): Promise<T> {
      const response = await fetch(host.origin + "/api/" + name, {
        method: "POST",
        headers: {
          origin: host.origin,
          authorization: "Bearer " + new URL(host.url).hash.slice(1),
        },
        body: JSON.stringify(args),
      });
      expect(response.ok).toBeTrue();
      return response.json();
    }
    return { host, api };
  };
  const nothing = { read: 0, total: 0, failed: 0, done: true };
  const plain = await started({});
  expect(await plain.api<object>("readSessionLogs")).toEqual(nothing);
  await plain.host.close();
  const { host, api } = await started({ logs: folders });
  try {
    await api("preferences", ["device", { outsideUsage: false }]);
    expect(await api<object>("readSessionLogs")).toEqual(nothing);
    await api("preferences", ["device", { outsideUsage: true }]);
    expect(await api<object>("readSessionLogs")).toMatchObject({ failed: 0, done: true });
    expect(total(await api<LoggedUsage>("loggedUsage"))).toBe(logTotals.all);
    await api("preferences", ["device", { outsideUsage: false }]);
    expect(await api<LoggedUsage>("loggedUsage")).toEqual({ sessions: [], rows: [] });
  } finally {
    await host.close();
  }
});

test("a read of a long log leaves the host free and goes on after a stop", async () => {
  const folders = await empty();
  const noise = JSON.stringify({ type: "user", message: { content: "x".repeat(200000) } }) + "\n";
  let content = "";
  for (let i = 0; i < 250; i++)
    content += noise + lines(claudeMessage("s", orbit, now + i, "n" + i, { fresh: 9, output: 1 }));
  await Bun.write(folders.file, content);
  usageLedger(db);
  const stopped = sessionLogs(db, folders);
  let turns = 0;
  function other() {
    turns++;
    // Enough to be saved once, not enough to be done.
    if (db.query("SELECT 1 FROM logFiles").get()) stopped.close();
    else setImmediate(other);
  }
  setImmediate(other);
  await expect(finish(stopped)).rejects.toThrow();
  expect(turns).toBeGreaterThan(10);
  const { offset } = db.query<{ offset: number }, []>("SELECT offset FROM logFiles").get()!;
  expect(offset).toBeGreaterThan(0);
  expect(offset).toBeLessThan(content.length);
  const logs = sessionLogs(db, folders);
  await finish(logs);
  expect(total(await logs.usage())).toBe(2500);
});
