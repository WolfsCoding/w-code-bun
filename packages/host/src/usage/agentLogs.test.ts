import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentLogsAt,
  agentTotals,
  agyConversation,
  agyUsage,
  openCodeMessages,
} from "@w-code/agents/fixtures/agent-logs";
import { modelId } from "@w-code/agents/logs/antigravity";
import type { LogFolders } from "@w-code/agents/sessionLogs";
import { logAgents } from "@w-code/agents/usageAgents";
import { sessionLogs } from "./sessionLogs";
import { usageLedger } from "./usage";

const now = Date.now();
let root: string;
let db: Database;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "wcb-test-"));
  db = new Database(":memory:");
});
afterEach(async () => {
  db.close();
  await rm(root, { recursive: true, force: true });
});
async function read(folders: LogFolders) {
  const logs = sessionLogs(db, folders);
  let progress;
  do progress = await logs.read(60000);
  while (!progress.done);
  const { sessions, rows } = await logs.usage();
  const all = rows.map((row) => ({ ...row, ...sessions[row.session] }));
  return {
    progress,
    all,
    total: (agent?: string) =>
      all
        .filter((row) => !agent || row.provider === agent)
        .reduce((sum, row) => sum + row.input + row.output, 0),
  };
}

test("the histories of the other agents add up to what the fixture's numbers do by hand", async () => {
  const orbit = join(root, "orbit");
  const folders = await agentLogsAt(root, orbit, now);
  usageLedger(db);
  const { progress, all, total } = await read(folders);
  expect(progress).toMatchObject({ failed: 0, done: true });
  const agents = logAgents.filter((agent) => agent !== "claude" && agent !== "codex");
  expect(Object.fromEntries(agents.map((agent) => [agent, total(agent)]))).toEqual({
    antigravity: agentTotals.antigravity,
    opencode: agentTotals.opencode,
    grok: agentTotals.grok,
    pi: agentTotals.pi,
  });
  const row = (model: string) => all.find((item) => item.model === model);
  expect(row("gemini-3.7-flash")).toMatchObject({
    id: "conversation-1",
    input: 1050,
    cachedInput: 900,
    cacheWrite: 50,
    output: 200,
    reasoning: 80,
  });
  expect(row("antigravity-model-1026")).toMatchObject({ input: 40, output: 10 });
  expect(row("made-up-coder")).toMatchObject({ folder: orbit, cachedInput: 500, reasoning: 40 });
  expect(row("grok-made-up")).toMatchObject({ input: 2000, cachedInput: 1500, output: 100 });
  expect(row("grok-small")).toMatchObject({ id: "g-1", input: 50 });
  expect(row("pi-model")).toMatchObject({ id: "pi-1", folder: orbit, input: 800, cachedInput: 700 });
  expect(row("Tools and summaries")).toMatchObject({ input: 25, output: 5 });
  // Reading again adds nothing.
  const again = await read(folders);
  expect([again.progress.total, again.total()]).toEqual([0, agentTotals.all]);
});

test("a message OpenCode is still writing is counted once, with its last numbers", async () => {
  const folder = join(root, "opencode");
  await agentLogsAt(root, root, now);
  const path = join(folder, "opencode.db");
  usageLedger(db);
  // OpenCode still has its database open, so the message is only in the file next to it.
  using open = new Database(path);
  open.run("PRAGMA wal_autocheckpoint=0");
  const message = { id: "m-9", session: "oc-9", time: now, model: "other" };
  const tokens = (output: number) => ({ input: 5, output, cache: { read: 0, write: 0 } });
  openCodeMessages(path, root, [{ ...message, tokens: tokens(1) }]);
  expect((await read({ opencode: [folder] })).total()).toBe(agentTotals.opencode + 6);
  openCodeMessages(path, root, [{ ...message, tokens: tokens(30) }]);
  expect((await read({ opencode: [folder] })).total()).toBe(agentTotals.opencode + 35);
});

test("a broken history is counted as failed and keeps the others", async () => {
  const folders = await agentLogsAt(root, root, now);
  await Bun.write(join(root, "agy", "broken.db"), "not a database");
  await Bun.write(join(root, "opencode", "opencode-next.db"), "not a database");
  usageLedger(db);
  const { progress, total } = await read(folders);
  expect(progress.failed).toBe(2);
  expect(total()).toBe(agentTotals.all);
  expect(await readdir(join(root, "grok", "g-1"))).toEqual(["updates.jsonl"]);
});

test("a turn the app ran on Antigravity is not counted a second time", async () => {
  usageLedger(db);
  const ledger = usageLedger(db);
  const start = Math.floor(Date.now() / 1000) * 1000;
  const turn = { thread: "t", turn: "one", provider: "antigravity", model: "" } as const;
  ledger.enter(turn, "conversation-9", start);
  await agentLogsAt(root, root, now);
  agyConversation(join(root, "agy", "conversation-9.db"), [
    { generation: agyUsage("mine", { fresh: 70, output: 7 }), model: "Gemini 4 Neon", time: start },
  ]);
  const folders = { antigravity: [join(root, "agy")] };
  expect((await read(folders)).total()).toBe(agentTotals.antigravity + 77);
  ledger.record({ ...turn, time: Date.now() }, { input: 70, output: 7 });
  ledger.leave(turn);
  expect((await read(folders)).total()).toBe(agentTotals.antigravity);
});

test("Antigravity's names become the IDs price lists use", () => {
  expect(
    ["Claude Opus 4.6 (Thinking)", "Claude 4.5 Sonnet", "Gemini 3.7 Flash (High)", "gpt-oss-120b"].map(
      modelId,
    ),
  ).toEqual(["claude-opus-4-6", "claude-sonnet-4-5", "gemini-3.7-flash", "gpt-oss-120b"]);
});
