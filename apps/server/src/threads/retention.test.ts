import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import type { Thread } from "@w-code/contracts";
import { pruneOldTools, pruneToolRows } from "./retention";
import { journalsAhead } from "./history";
import { stepStore } from "./threadRows";

test("pruning protects small profiles, recent forks and conversation text", () => {
  using db = new Database(":memory:");
  const steps = stepStore(db);
  const day = 86400000;
  const now = 100 * day;
  const long = "whole output".repeat(200);
  const message = (turnId: string, name = "Command") => ({
    role: "assistant" as const,
    turnId,
    text: "Answer",
    finishedAt: now - 4 * day,
    steps: [{ id: "s", name, status: "completed" as const, detail: "short", output: long }],
  });
  const put = (thread: Partial<Thread>) =>
    db.run("INSERT INTO threads VALUES('p',?,0,?)", [
      thread.id!,
      JSON.stringify(steps.setApart(thread as Thread)),
    ]);
  put({ id: "old", updated: now - 33 * day, messages: [message("first"), message("shared")] });
  put({ id: "child", agent: "delegate", updated: now - 3 * day, messages: [message("delegate")] });
  put({
    id: "recent",
    updated: now - day,
    messages: [message("before"), message("compact", "Compact context"), message("after")],
  });
  put({
    id: "fork",
    updated: now - day,
    messages: [
      { role: "assistant", turnId: "shared", stepCount: 1, text: "Answer", finishedAt: now - 4 * day },
    ],
  });
  journalsAhead(db);
  db.run(
    "INSERT INTO turns VALUES('p','old','first','codex','read-only','Question',0,'done',NULL,'full',0,NULL)",
  );
  db.run("INSERT INTO commandOutputs VALUES('p','old','first','s',?)", [long]);
  for (const event of [
    { type: "tool", value: message("first").steps[0] },
    { type: "text", value: "Answer" },
  ]) {
    db.run("INSERT INTO turnEvents VALUES(NULL,'p','old','first',0,?)", [JSON.stringify(event)]);
  }
  pruneOldTools(db, now);
  expect(steps.read("first")).toHaveLength(1);
  pruneToolRows(db, now);
  expect(steps.read("first")).toBeUndefined();
  expect(db.query("SELECT * FROM commandOutputs").all()).toEqual([]);
  expect(db.query("SELECT payload FROM turnEvents").all()).toEqual([
    { payload: JSON.stringify({ type: "text", value: "Answer" }) },
  ]);
  expect(steps.read("shared")?.[0]?.output).toBe(long);
  expect(steps.read("delegate")).toBeUndefined();
  expect(steps.read("before")?.[0].output).toBeUndefined();
  expect(steps.read("before")?.[0].detail).toBe("short");
  expect(steps.read("after")?.[0].output).toBe(long);
  const row = db.query<{ data: string }, []>("SELECT data FROM threads WHERE id='old'").get()!;
  expect(JSON.parse(row.data).messages[0]).toEqual({
    role: "assistant",
    turnId: "first",
    text: "Answer",
    finishedAt: now - 4 * day,
  });
});
