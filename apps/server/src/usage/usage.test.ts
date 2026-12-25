import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { realpath, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fixture } from "@w-code/testing/fixture";
import { runAgentWith } from "@w-code/agents";
import { readLimitsWith } from "@w-code/agents/limits";
import { Workspace } from "@w-code/workspace";
import { history } from "../threads/history";
import { startHost } from "..";
import { usageLedger } from "./usage";
import type { Message, TokenUsage, UsageRecord, WireEvent } from "@w-code/contracts";

let project: Awaited<ReturnType<typeof fixture>>;
const assets = resolve(import.meta.dir, "../../../../examples/frontend");
const fake = resolve(import.meta.dir, "../../../../packages/agents/src/fixtures/fake-cli.ts");
beforeEach(async () => {
  project = await fixture();
});
afterEach(async () => {
  await rm(project.profile, { recursive: true, force: true });
});
const client =
  (host: ReturnType<typeof startHost>) =>
  (name: string, args: unknown = []) =>
    fetch(host.origin + "/api/" + name, {
      method: "POST",
      headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
      body: JSON.stringify(args),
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

for (const filled of [false, true])
  test(`Codex session totals in an older profile become the usage of each turn${filled ? ", also where the ledger already holds them" : ""}`, () => {
    const db = new Database(project.database);
    const journal = history(db, project.root, new Workspace(project.root));
    const totals = [
      ["one", "s1", { input: 1000, output: 100 }],
      ["two", "s1", { input: 3000, output: 250, cachedInput: 1500, reasoning: 20 }],
      ["fresh", "s2", { input: 5000, output: 900 }],
      ["three", "s1", { input: 3500, output: 300, cachedInput: 1900, reasoning: 30 }],
      ["reset", "s1", { input: 700, output: 40, cachedInput: 600 }],
    ] as const;
    for (const [turnId, session, value] of totals) {
      const turn = journal.start({
        id: "a",
        workspace: project.root,
        turnId,
        provider: "codex",
        model: "",
        access: "full-access",
        prompt: "x",
        userText: "x",
      });
      turn.append({ type: "session", value: session });
      turn.append({ type: "usage", value });
      turn.finish({ type: "end", value: "" }, "completed", "", []);
    }
    const messages = totals.map(([turnId, , usage]) => ({ role: "assistant", text: "", turnId, usage }));
    const undated = { role: "assistant", text: "", usage: { input: 9, output: 9 } };
    db.run("INSERT OR REPLACE INTO projects VALUES(?,?)", [
      project.root,
      JSON.stringify({ threads: [{ id: "a", messages: [undated, ...messages] }] }),
    ]);
    if (filled) {
      // What the first build with a ledger left behind: the totals, and the model it ran.
      db.run(`CREATE TABLE turnUsage(
        frontend TEXT NOT NULL, thread TEXT NOT NULL, turn TEXT NOT NULL,
        provider TEXT NOT NULL, model TEXT NOT NULL, time INTEGER NOT NULL,
        input INTEGER NOT NULL, output INTEGER NOT NULL, cachedInput INTEGER NOT NULL,
        cacheWrite INTEGER NOT NULL, reasoning INTEGER NOT NULL,
        PRIMARY KEY(frontend,thread,turn))`);
      for (const [turnId, , { input, output }] of totals)
        db.run("INSERT INTO turnUsage VALUES('','a',?,'codex','gpt-test',5,?,?,0,0,0)", [
          turnId,
          input,
          output,
        ]);
    }

    const spent = {
      one: [1000, 100],
      two: [2000, 150],
      fresh: [5000, 900],
      three: [500, 50],
      reset: [700, 40],
    };
    for (const ledger of [usageLedger(db), usageLedger(db)]) {
      const rows = ledger.list();
      expect(Object.fromEntries(rows.map((row) => [row.turn, [row.input, row.output]]))).toEqual(spent);
      expect(rows.find((row) => row.turn === "three")).toMatchObject({
        cachedInput: 400,
        reasoning: 10,
      });
      if (filled) expect(rows[0]).toMatchObject({ model: "gpt-test", time: 5 });
    }
    const { data } = db
      .query<{ data: string }, [string]>("SELECT data FROM projects WHERE root=?")
      .get(project.root)!;
    const [first, ...rest] = JSON.parse(data).threads[0].messages;
    expect(first).toEqual(undated);
    expect(
      Object.fromEntries(rest.map((m: Message) => [m.turnId, [m.usage?.input, m.usage?.output]])),
    ).toEqual(spent);
    const replayed = journal.turnEvents("a", "two").find(({ event }) => event.type === "usage");
    expect(replayed?.event.value).toMatchObject({ input: 2000, output: 150 });
    // The next turn of the session counts from the last total in the journal.
    expect(usageLedger(db).spent("s1", { input: 900, output: 50, cachedInput: 650 })).toEqual({
      input: 200,
      output: 10,
      cachedInput: 50,
    });
    db.close();
  });

test("a resumed Codex session reports a running total, and each turn keeps its own part", async () => {
  const root = await realpath(project.root);
  const script: [session: string, usage: TokenUsage][] = [
    ["s1", { input: 1000, output: 100, cachedInput: 400 }],
    ["s1", { input: 2000, output: 200, cachedInput: 800 }],
    ["s1", { input: 3500, output: 300, cachedInput: 1200 }],
    // A compaction started the count again.
    ["s1", { input: 600, output: 50 }],
    ["s1", { input: 900, output: 80 }],
    // The thread starts a session of its own again.
    ["s2", { input: 1200, output: 90 }],
  ];
  const expected = [
    [1000, 100],
    [1000, 100],
    [1500, 100],
    [600, 50],
    [300, 30],
    [1200, 90],
  ];
  const turns = script.entries();
  const streamed: number[][] = [];
  let records: UsageRecord[] = [];
  // Half of the turns run after a restart.
  for (let start = 0; start < 2; start++) {
    const host = startHost({
      ...project,
      assets,
      run: async (_, emit) => {
        const [, [session, usage]] = turns.next().value!;
        emit({ type: "session", value: session });
        emit({ type: "usage", value: usage });
      },
    });
    const api = client(host);
    try {
      await api("init");
      for (let turn = 0; turn < 3; turn++) {
        const job = { workspace: root, id: "x", provider: "codex", access: "read-only" };
        const text = await (await api("run", { ...job, prompt: "hi", userText: "hi" })).text();
        const events: WireEvent[] = text
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        for (const event of events)
          if (event.type === "usage") streamed.push([event.value.input, event.value.output]);
      }
      records = await (await api("usage")).json();
    } finally {
      await host.close();
    }
  }
  expect(streamed).toEqual(expected);
  expect(records.map((row) => [row.input, row.output])).toEqual(expected);
  expect(records[1].cachedInput).toBe(400);
});

test("a forked Codex session does not count what its original had used", () => {
  using db = new Database(":memory:");
  const ledger = usageLedger(db);
  ledger.start("original", { input: 900, output: 90 });
  // Importing the conversation again later cannot move the count back.
  ledger.start("original", { input: 1, output: 1 });
  expect(ledger.spent("copy", { input: 1000, output: 100 }, "original")).toEqual({
    input: 100,
    output: 10,
  });
  expect(ledger.spent("fresh", { input: 50, output: 5 })).toEqual({ input: 50, output: 5 });
  // Codex stops counting the turns that a rewind took out of the session.
  const held = { input: 300, output: 30 };
  expect(ledger.spent("original", { input: 340, output: 34 }, "original", held)).toEqual({
    input: 40,
    output: 4,
  });
});

test("a turn's usage is recorded with its model and outlives its thread", async () => {
  const root = await realpath(project.root);
  const host = startHost({
    ...project,
    assets,
    run: (input, emit) => runAgentWith(input, emit, [process.execPath, fake, input.provider, "usage"]),
  });
  const api = client(host);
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

test("a turn whose usage cannot be recorded still ends with its answer", async () => {
  const root = await realpath(project.root);
  const host = startHost({
    ...project,
    assets,
    run: (input, emit) => runAgentWith(input, emit, [process.execPath, fake, input.provider, "usage"]),
  });
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const db = new Database(project.database);
    db.run(`CREATE TRIGGER broken BEFORE INSERT ON turnUsage
      BEGIN SELECT RAISE(ABORT,'ledger write failed'); END`);
    db.close();
    for (const provider of ["codex", "claude"]) {
      const job = { workspace: root, id: provider, provider, access: "read-only" };
      const text = await (await client(host)("run", { ...job, prompt: "hi", userText: "hi" })).text();
      const events: WireEvent[] = text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(events.map((event) => event.type)).toContain("usage");
      expect(events.at(-1)).toMatchObject({ type: "end" });
    }
    expect(logged).toHaveBeenCalledTimes(2);
  } finally {
    logged.mockRestore();
    await host.close();
  }
});

test("limits asked for again within a minute come from the last read, unless asked fresh", async () => {
  let reads = 0;
  const host = startHost({
    ...project,
    assets,
    run: async () => {},
    limits: async () => [{ provider: "claude", checkedAt: ++reads, error: "Not signed in." }],
  });
  const api = client(host);
  const checked = async (args?: unknown) =>
    ((await (await api("usageLimits", args)).json()) as { checkedAt: number }[])[0].checkedAt;
  try {
    expect(await checked()).toBe(1);
    expect(await checked()).toBe(1);
    expect(await checked([true])).toBe(2);
    expect(await checked([false])).toBe(2);
    expect(reads).toBe(2);
  } finally {
    await host.close();
  }
});

test("closing the app stops a limits CLI that has not answered", async () => {
  const started = Promise.withResolvers<{ read: ReturnType<typeof readLimitsWith> }>();
  const host = startHost({
    ...project,
    assets,
    run: async () => {},
    limits(signal) {
      const read = readLimitsWith(
        (provider) => (provider === "claude" ? [process.execPath, fake, provider, "silent"] : undefined),
        signal,
      );
      started.resolve({ read });
      return read;
    },
  });
  const request = client(host)("usageLimits").catch(() => {});
  const { read } = await started.promise;
  await host.close();
  // The read ends when the CLI's output does. Left alone, the CLI has 20 seconds.
  expect(await read).toMatchObject([{ provider: "claude", error: expect.any(String) }]);
  await request;
});

test("a host with its own agent spends no reset and loads no prices unless it is given the means", async () => {
  const closed = startHost({ ...project, assets, run: async () => {} });
  try {
    expect((await client(closed)("redeemReset", ["codex"])).ok).toBeFalse();
    expect(await (await client(closed)("modelPrices", [["gpt-test"]])).json()).toEqual({});
    expect((await client(closed)("modelPrices", ["gpt-test"])).ok).toBeFalse();
  } finally {
    await closed.close();
  }
  let used = 90;
  const asked: unknown[] = [];
  const host = startHost({
    ...project,
    assets,
    run: async () => {},
    limits: async () => [
      { provider: "codex", checkedAt: 1, windows: [{ label: "Session", usedPercent: used }] },
    ],
    redeem: async (provider, option) => {
      asked.push([provider, option]);
      used = 0;
      return "reset";
    },
  });
  const api = client(host);
  try {
    await api("usageLimits");
    for (const args of [[], ["other"], ["claude", 5]])
      expect((await api("redeemReset", args)).ok).toBeFalse();
    expect(await (await api("redeemReset", ["claude", "grant_a"])).json()).toBe("reset");
    expect(asked).toEqual([["claude", "grant_a"]]);
    expect(await (await api("usageLimits", [true])).json()).toMatchObject([
      { windows: [{ usedPercent: 0 }] },
    ]);
  } finally {
    await host.close();
  }
});
