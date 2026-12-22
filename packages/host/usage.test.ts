import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { realpath, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fixture } from "../../scripts/fixture";
import { runAgentWith } from "../agents";
import { Workspace } from "../workspace";
import { history } from "./history";
import { startHost } from "./index";
import { usageLedger } from "./usage";
import type { UsageRecord } from "../protocol";

let project: Awaited<ReturnType<typeof fixture>>;
const assets = resolve(import.meta.dir, "../../examples/frontend");
const fake = resolve(import.meta.dir, "../agents/fixtures/fake-cli.ts");
beforeEach(async () => {
  project = await fixture();
});
afterEach(async () => {
  await rm(project.profile, { recursive: true, force: true });
});

test("a profile from before the ledger keeps the usage its journal recorded, with its time", () => {
  const db = new Database(project.database);
  const turn = {
    provider: "codex",
    model: "",
    access: "full-access",
    prompt: "x",
    userText: "x",
  } as const;
  const workspace = new Workspace(project.root);
  const builtin = history(db, project.root, workspace);
  const first = builtin.start({ ...turn, id: "a", workspace: project.root, turnId: "one" });
  first.append({ type: "text", value: '{"type":"usage"} is only text here' });
  first.append({ type: "usage", value: { input: 40, output: 2 } });
  first.finish({ type: "end", value: "" }, "completed", "", []);
  // A turn that reported nothing has no row.
  const silent = builtin.start({ ...turn, id: "a", workspace: project.root, turnId: "two" });
  silent.finish({ type: "end", value: "" }, "completed", "", []);
  const custom = history(db, JSON.stringify([project.root, "panel"]), workspace);
  const other = custom.start({ ...turn, provider: "claude", id: "b", workspace: project.root });
  other.append({ type: "usage", value: { input: 7, output: 1, cachedInput: 5 } });
  const time = db.query<{ time: number }, []>("SELECT time FROM turnEvents WHERE thread='a'").all();

  const ledger = usageLedger(db);
  expect(ledger.list()).toEqual([
    {
      thread: "a",
      turn: "one",
      provider: "codex",
      model: "",
      time: time[1].time,
      input: 40,
      output: 2,
      cachedInput: 0,
      cacheWrite: 0,
      reasoning: 0,
    },
  ]);
  expect(usageLedger(db, "panel").list()).toMatchObject([
    { thread: "b", provider: "claude", input: 7, output: 1, cachedInput: 5 },
  ]);
  // The journal is read once. Later rows come from the turns themselves.
  ledger.record(
    { thread: "a", turn: "one", provider: "codex", model: "gpt-test", time: 5 },
    { input: 50, output: 3, reasoning: 1 },
  );
  db.run("DELETE FROM turnUsage WHERE thread='b'");
  expect(usageLedger(db).list()).toMatchObject([{ model: "gpt-test", input: 50, reasoning: 1 }]);
  expect(usageLedger(db, "panel").list()).toEqual([]);
  db.close();
});

test("a copy of the journal that was cut short starts over at the next start", () => {
  const db = new Database(project.database);
  const journal = history(db, project.root, new Workspace(project.root));
  for (const turnId of ["one", "two"]) {
    const turn = journal.start({
      id: "a",
      workspace: project.root,
      turnId,
      provider: "claude",
      model: "",
      access: "full-access",
      prompt: "x",
      userText: "x",
    });
    turn.append({ type: "usage", value: { input: 40, output: 2 } });
    turn.finish({ type: "end", value: "" }, "completed", "", []);
  }
  // Stands in for the app being killed after the first row was copied.
  const second = "thread='a' AND id='two' AND payload LIKE '{\"type\":\"usage\"%'";
  const { payload } = db
    .query<{ payload: string }, []>("SELECT payload FROM turnEvents WHERE " + second)
    .get()!;
  db.run('UPDATE turnEvents SET payload=\'{"type":"usage"\' WHERE ' + second);
  expect(() => usageLedger(db)).toThrow();
  db.run("UPDATE turnEvents SET payload=? WHERE id='two' AND payload='{\"type\":\"usage\"'", [payload]);
  expect(
    usageLedger(db)
      .list()
      .map((row) => row.turn),
  ).toEqual(["one", "two"]);
  db.close();
});

test("a turn's usage is recorded with its model and outlives its thread", async () => {
  const root = await realpath(project.root);
  const host = startHost({
    ...project,
    assets,
    run: (input, emit) => runAgentWith(input, emit, [process.execPath, fake, input.provider, "usage"]),
  });
  const api = (name: string, args: unknown = []) =>
    fetch(host.origin + "/api/" + name, {
      method: "POST",
      headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
      body: JSON.stringify(args),
    });
  try {
    await api("init");
    const before = Date.now();
    const job = { workspace: root, access: "read-only", prompt: "hi", userText: "hi" };
    await (
      await api("run", { ...job, id: "x", turnId: "t1", provider: "codex", model: "gpt-test" })
    ).text();
    await (await api("run", { ...job, id: "y", turnId: "t2", provider: "claude", model: "" })).text();
    const records: UsageRecord[] = await (await api("usage")).json();
    expect(records).toMatchObject([
      {
        thread: "x",
        turn: "t1",
        provider: "codex",
        model: "gpt-test",
        input: 1200,
        output: 300,
        cachedInput: 800,
        reasoning: 100,
      },
      {
        thread: "y",
        turn: "t2",
        provider: "claude",
        model: "claude-test-1",
        input: 1000,
        output: 250,
        cachedInput: 900,
        cacheWrite: 60,
      },
    ]);
    expect(records[0].time).toBeGreaterThanOrEqual(before);
    expect(await (await api("forgetThread", [root, "x"])).json()).toBeTrue();
    expect(((await (await api("usage")).json()) as UsageRecord[]).map((r) => r.thread)).toEqual([
      "x",
      "y",
    ]);
    // A host with its own agent asks no installed CLI about limits.
    expect(await (await api("usageLimits")).json()).toEqual([]);
  } finally {
    await host.close();
  }
});
