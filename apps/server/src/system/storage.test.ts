import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StoragePart } from "@w-code/contracts";
import { sessionLogs } from "../usage/sessionLogs";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { makeStorage, storage, storageParts } from "./storage";

let folder: string;
let db: Database;
let logged: string;
let busy: boolean;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "wcb-storage-"));
  db = new Database(join(folder, "state.sqlite"), { create: true });
  logged = "an event";
  busy = false;
});
afterEach(async () => {
  db.close();
  await rm(folder, { recursive: true, force: true });
});

const secret = "0123456789abcdef0123456789abcdef";
const old = new Date(Date.now() - 25 * 3600000);
async function filled() {
  db.run("CREATE TABLE turnSessions(frontend TEXT, provider TEXT, session TEXT)");
  const logs = sessionLogs(db, { claude: [], codex: [] });
  db.run("CREATE TABLE threads(id INTEGER PRIMARY KEY, text TEXT)");
  const thread = db.query("INSERT INTO threads VALUES(?,?)");
  for (let id = 0; id < 50; id++) thread.run(id, "x".repeat(4000));
  db.run("INSERT INTO logSessions VALUES(1,'codex','a','C:/work',NULL)");
  const usage = db.query("INSERT INTO logUsage VALUES(?,1,'m',1,1,1,1,1,1)");
  db.transaction(() => {
    for (let key = 0; key < 5000; key++) usage.run(key);
  })();
  for (const name of ["secrets", "projects/mine", "scratch", "temp/wcb-images-old", "temp/wcb-text-new"])
    await mkdir(join(folder, name), { recursive: true });
  const files = {
    ["secrets/" + secret]: "hunter2",
    "secrets/notes.txt": "mine",
    "projects/mine/code.ts": "code",
    "scratch/idea.md": "idea",
    "temp/wcb-images-old/0.png": "12345",
    "temp/wcb-text-new/schema.json": "{}",
    "temp/wcb-images-file": "a file with such a name",
    "temp/other": "of another app",
  };
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
  for (const name of ["wcb-images-old", "wcb-images-file", "other"])
    await utimes(join(folder, "temp", name), old, old);
  const store = storage({
    database: join(folder, "state.sqlite"),
    db,
    logs,
    log: { size: () => logged.length, clear: () => (logged = "") },
    busy: () => busy,
    temporary: join(folder, "temp"),
  });
  return { store, files: Object.keys(files) };
}
const threads = () => db.query("SELECT count(*) n, sum(length(text)) size FROM threads").get();

test("the sizes add up to the database and count only the app's own files", async () => {
  const { store } = await filled();
  const use = await store.read();
  expect(use.kept + use.usage.bytes + use.space.bytes).toBe(statSync(join(folder, "state.sqlite")).size);
  expect(use.usage.bytes).toBeGreaterThan(5000 * 9);
  expect(use).toMatchObject({
    folder,
    window: 0,
    usage: { count: 1 },
    log: { bytes: 8 },
    secrets: { bytes: 7, count: 1 },
    temporary: { bytes: 5, count: 1 },
  });
});

test("each part clears what it names and leaves everything else", async () => {
  const { store, files } = await filled();
  const before = threads();
  const gone: Record<StoragePart, string[]> = {
    usage: [],
    space: [],
    log: [],
    secrets: ["secrets/" + secret],
    temporary: ["temp/wcb-images-old/0.png"],
  };
  const deleted: string[] = [];
  for (const part of storageParts) {
    const was = await store.read();
    const now = await store.clear(part);
    deleted.push(...gone[part]);
    expect(files.filter((name) => !existsSync(join(folder, name)))).toEqual(deleted);
    expect(threads()).toEqual(before);
    if (part === "usage") {
      expect(now.usage).toEqual({ bytes: 0, count: 0 });
      expect(now.space.bytes).toBeGreaterThan(was.space.bytes);
    } else expect(now[part].bytes).toBe(0);
    for (const other of storageParts)
      if (other !== part && !(part === "usage" && other === "space") && part !== "space")
        expect(now[other]).toEqual(was[other]);
  }
  expect(logged).toBe("");
  expect((await readdir(join(folder, "temp"))).sort()).toEqual([
    "other",
    "wcb-images-file",
    "wcb-text-new",
  ]);
  expect((await store.read()).kept).toBe(statSync(join(folder, "state.sqlite")).size);
});

test("cleanup is lazy and a failed log clear preserves its cause without reading a new report", async () => {
  const failure = Error("file in use");
  let reads = 0;
  let clears = 0;
  const options = {
    database: join(folder, "state.sqlite"),
    db,
    temporary: join(folder, "temp"),
    log: {
      size: () => ++reads,
      clear: () => {
        clears++;
        throw failure;
      },
    },
    busy: () => false,
  };
  const clear = makeStorage(options).clear("log");
  expect(clears).toBe(0);
  const result = await Effect.runPromise(Effect.result(clear));
  expect(Result.isFailure(result) && result.failure.operation).toBe("log");
  expect(Result.isFailure(result) && result.failure.cause).toBe(failure);
  await expect(storage(options).clear("log")).rejects.toBe(failure);
  expect(clears).toBe(2);
  expect(reads).toBe(0);
});

test("nothing else can be named, and the database is not rewritten during a turn", async () => {
  const { store } = await filled();
  for (const part of ["threads", "kept", "window", "", null, "constructor"])
    expect(store.clear(part)).rejects.toThrow("This cannot be cleared.");
  busy = true;
  expect(store.clear("space")).rejects.toThrow("An agent is working.");
});
