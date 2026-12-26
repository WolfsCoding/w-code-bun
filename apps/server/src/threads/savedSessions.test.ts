import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, realpath, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claudeFile,
  ids,
  said,
  codexFile,
  savedConversations,
} from "@w-code/testing/savedConversations";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { Worktrees } from "@w-code/workspace/worktrees";
import { locate, locateEffect, savedSessions, SavedSessions, type SessionHomes } from "./savedSessions";

let base: string;
let orbit: string;
let comet: string;
let homes: SessionHomes;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "wcb-saved-")));
  orbit = join(base, "orbit");
  comet = join(base, "comet");
  await mkdir(orbit);
  await mkdir(comet);
  homes = await savedConversations(base, orbit, comet);
});
afterEach(() => rm(base, { recursive: true, force: true }));

async function contentsOf(folder: string) {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  return Object.fromEntries(
    await Promise.all(files.map(async (file) => [file, await Bun.file(file).text()])),
  );
}

test("lists conversations by last use, without subagents and known sessions, and changes no file", async () => {
  const before = [await contentsOf(homes.claude), await contentsOf(homes.codex)];
  const sessions = savedSessions(homes);
  expect(
    (await sessions.list(new Set())).map(({ id, title, folder }) => ({ id, title, folder })),
  ).toEqual([
    { id: ids.search, title: "Case-insensitive project search", folder: orbit },
    { id: ids.tests, title: "Fix launch tests", folder: comet },
    { id: ids.branched, title: "Fix the code instead", folder: comet },
    { id: ids.gone, title: "Plan the old release", folder: join(base, "deleted-project") },
  ]);
  expect((await sessions.list(new Set([ids.search, ids.gone]))).map(({ id }) => id)).toEqual([
    ids.tests,
    ids.branched,
  ]);
  await sessions.read("claude", ids.search);
  await sessions.read("codex", ids.branched);
  expect([await contentsOf(homes.claude), await contentsOf(homes.codex)]).toEqual(before);
});

test("a malformed conversation fails only its own import and leaves other sessions visible", async () => {
  const id = "77777777-7777-4777-8777-777777777777";
  await Bun.write(
    join(homes.claude, "projects/x", id + ".jsonl"),
    JSON.stringify({ type: "user", cwd: orbit, message: { content: 42 } }),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const sessions = yield* SavedSessions;
      const listed = yield* sessions.list(new Set());
      expect(listed.map((session) => session.id)).toEqual([
        ids.search,
        ids.tests,
        ids.branched,
        ids.gone,
      ]);
      const imported = yield* Effect.result(sessions.read("claude", id));
      expect(Result.isFailure(imported) && imported.failure._tag).toBe("PersistenceError");
    }).pipe(Effect.provide(SavedSessions.layer(homes))),
  );
});

test("reads a Claude conversation without setup text and what a rewind took back", async () => {
  const { messages, model, omitted } = await savedSessions(homes).read("claude", ids.search);
  expect(messages.map(({ role, text }) => [role, text])).toEqual([
    ["user", "Make search ignore case"],
    ["assistant", "Search now ignores case."],
    ["user", "Does it match tags too?"],
    ["assistant", "Yes, tags match too."],
  ]);
  expect(messages[1].workMessages).toEqual([{ stepIndex: 0, text: "Let me change it." }]);
  expect(messages[1].steps).toMatchObject([
    { name: "Edit", detail: "src/search.ts", status: "completed" },
  ]);
  expect(JSON.stringify(messages)).not.toContain("secret output");
  expect({ model, omitted }).toEqual({ model: "claude-opus-5-5", omitted: 0 });
});

test("reads a Codex conversation together with the one it was branched from", async () => {
  const { messages, model, total } = await savedSessions(homes).read("codex", ids.branched);
  expect(messages.map(({ role, text }) => [role, text])).toEqual([
    ["user", "Why do the launch tests fail?"],
    ["assistant", "The launch window is **3** in the code and 5 in the test."],
    ["user", "Fix the code instead"],
    ["assistant", "The launch window is 5 now."],
  ]);
  expect(messages[1].steps).toMatchObject([{ name: "Command", detail: "bun test lib" }]);
  expect(messages[1].workMessages).toEqual([
    { stepIndex: 0, text: "I will run them first.", commentary: true },
  ]);
  expect({ model, total }).toEqual({ model: "gpt-6.3-astra", total: { input: 1500, output: 130 } });
});

test("shows a typed command, a message sent mid-turn and undone Codex turns as they were", async () => {
  const id = "77777777-7777-4777-8777-777777777777";
  await Bun.write(
    join(homes.claude, "projects/x", id + ".jsonl"),
    claudeFile(orbit, [
      {
        type: "user",
        message: { content: "<command-name>/review</command-name><command-args>src</command-args>" },
      },
      { type: "assistant", message: { content: [{ type: "text", text: "Reviewing." }] } },
      {
        type: "attachment",
        attachment: { type: "queued_command", commandMode: "prompt", prompt: "Only the tests" },
      },
      { type: "assistant", message: { content: [{ type: "text", text: "The tests look good." }] } },
    ]),
  );
  const undone = "88888888-8888-4888-8888-888888888888";
  await Bun.write(
    join(homes.codex, `sessions/2026/11/04/rollout-2026-11-04T09-00-00-${undone}.jsonl`),
    codexFile([
      { type: "session_meta", payload: { id: undone, cwd: comet } },
      said("user", "Keep this"),
      said("assistant", "Kept."),
      said("user", "Undo this"),
      said("assistant", "Undone."),
      { type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 1 } },
      said("user", "Then this"),
    ]),
  );
  const sessions = savedSessions(homes);
  const claude = await sessions.read("claude", id);
  expect(claude.messages.map(({ text }) => text)).toEqual(["/review src", "The tests look good."]);
  expect(claude.messages[1].workMessages).toEqual([
    { stepIndex: 0, text: "Reviewing." },
    { stepIndex: 0, text: "Only the tests", steer: true },
  ]);
  const codex = await sessions.read("codex", undone);
  expect(codex.messages.map(({ text }) => text)).toEqual(["Keep this", "Kept.", "Then this"]);
});

test("a Codex conversation that was rewound is read without the turns that were taken back", async () => {
  const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const parts = ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "cccccccc-cccc-4ccc-8ccc-cccccccccccc"];
  const meta = (history_base?: object) => ({
    type: "session_meta",
    payload: { id, cwd: comet, history_mode: "paginated", history_base },
  });
  const turn = (text: string) => [said("user", text), said("assistant", text + " done")];
  const from = (thread_id: string, kept: Parameters<typeof codexFile>[0]) =>
    meta({ thread_id, end_byte_offset: Buffer.byteLength(codexFile(kept)) });
  const lost = "Codex could not read the local image at `C:/shot.png`: Not found (os error 2)\n";
  const first = [meta(), said("user", lost + "One"), said("assistant", "One done")];
  const second = [from(id, first), ...turn("Three")];
  const files = {
    [id]: [...first, ...turn("Two")],
    [`${id}_${parts[0]}`]: [...second, ...turn("Four")],
    [`${id}_${parts[1]}`]: [from(parts[0], second), ...turn("Five")],
  };
  const time = new Date("2026-11-05T09:00:00Z");
  for (const [name, records] of Object.entries(files)) {
    const path = join(homes.codex, `sessions/2026/11/05/rollout-2026-11-05T09-00-00-${name}.jsonl`);
    await Bun.write(path, codexFile(records));
    await utimes(path, time, time);
  }
  const sessions = savedSessions(homes);
  const { messages } = await sessions.read("codex", id);
  expect(messages.map(({ text }) => text)).toEqual([
    ...["One", "One done", "Three", "Three done", "Five", "Five done"],
  ]);
  const listed = (await sessions.list(new Set())).filter((session) => session.id === id);
  expect(listed.map(({ title }) => title)).toEqual(["One"]);
});

test("keeps the first and the latest messages of a long conversation", async () => {
  const id = "99999999-9999-4999-8999-999999999999";
  await Bun.write(
    join(homes.claude, "projects/x", id + ".jsonl"),
    claudeFile(
      orbit,
      Array.from({ length: 900 }, (_, index) =>
        index % 2
          ? { type: "assistant", message: { content: [{ type: "text", text: "Reply " + index }] } }
          : { type: "user", message: { content: "Message " + index } },
      ),
    ),
  );
  const { messages, omitted } = await savedSessions(homes).read("claude", id);
  expect(messages).toHaveLength(400);
  expect(omitted).toBe(500);
  expect([messages[0].text, messages[1].text, messages[399].text]).toEqual([
    "Message 0",
    "Reply 501",
    "Reply 899",
  ]);
});

test("finds the project or worktree a conversation belongs to", async () => {
  const found = await savedSessions(homes).list(new Set());
  const project = { id: orbit, root: orbit, name: "orbit" };
  const located = await locate(found, [project], async () => [orbit, comet]);
  const native = await Effect.runPromise(
    Effect.gen(function* () {
      const sessions = yield* SavedSessions;
      return yield* locateEffect(yield* sessions.list(new Set()), [project]);
    }).pipe(
      Effect.provide(SavedSessions.layer(homes)),
      Effect.provideService(Worktrees, {
        ...Worktrees.live,
        checkouts: () =>
          Effect.succeed([
            {
              path: comet,
              head: "",
              branch: "",
              current: false,
              locked: false,
              unavailable: false,
              status: "Clean" as const,
            },
          ]),
      }),
    ),
  );
  expect(native).toEqual(located);
  expect(located.map(({ home, missing }) => ({ home, missing }))).toEqual([
    { home: { project: orbit }, missing: undefined },
    { home: { project: orbit, worktree: comet }, missing: undefined },
    { home: { project: orbit, worktree: comet }, missing: undefined },
    { home: undefined, missing: true },
  ]);
  const alone = await locate(found, [project], async () => Promise.reject(Error("No repository")));
  expect(alone[1]).toMatchObject({ folder: comet, home: undefined });
});
