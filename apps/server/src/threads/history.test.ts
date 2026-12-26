import { Effect, Fiber } from "effect";
import { test, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { lstatSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { fixture } from "@w-code/testing/fixture";
import { Workspace } from "@w-code/workspace";
import { forgetTurns, history, historyAdapter, NEW_SESSION, TurnJournal } from "./history";
import { snapshot, snapshotEffect, changes } from "./checkpoints";
import type { Thread, Job } from "@w-code/contracts";

let project: Awaited<ReturnType<typeof fixture>>,
  db: Database,
  workspace: Workspace,
  threads: Thread[],
  owner: { project: string },
  job: Job;
beforeEach(async () => {
  project = await fixture();
  db = new Database(project.database);
  workspace = new Workspace(project.root);
  const row = db.query<{ data: string }, []>("SELECT data FROM projects").get()!;
  owner = { project: project.root };
  threads = (JSON.parse(row.data).threads as Omit<Thread, "project">[]).map((thread) => ({
    ...thread,
    ...owner,
  }));
  job = {
    id: threads[0].id,
    workspace: project.root,
    turnId: "turn-1",
    userText: "Explain",
    provider: "codex",
    model: "",
    access: "full-access",
    prompt: "Explain with private attachment",
  };
});
afterEach(async () => {
  db.close();
  await rm(project.profile, { recursive: true, force: true });
});

test("replays interrupted turns after a database restart and preserves a later session reset", () => {
  const log = history(db, project.root, workspace);
  const turn = log.start(job);
  turn.append({ type: "session", value: "resume-1" });
  turn.append({ type: "text", value: "Partial response" });
  db.close();
  db = new Database(project.database);
  const next = history(db, project.root, workspace);
  const restored = next.recover(threads, owner)[0];
  expect(restored.messages.slice(-3).map((m) => m.role)).toEqual(["user", "assistant", "error"]);
  expect(restored.messages.at(-2)?.text).toBe("Partial response");
  expect(restored.sessionId).toBe("resume-1");
  expect(next.turns(job.id)[0].status).toBe("interrupted");
  expect(JSON.stringify(next.turns(job.id))).not.toContain("private attachment");
  next.acknowledge(threads);
  restored.sessionId = undefined;
  expect(next.recover(threads, owner)[0].sessionId).toBeUndefined();
  expect(next.turnEvents(job.id, "turn-1", 1).map((e) => e.event.type)).toEqual(["text", "error"]);
  expect(next.turnEvents("wrong", "turn-1")).toHaveLength(0);
  expect(history(db, "custom", workspace).turns(job.id)).toHaveLength(0);
});
test("a thread rebuilt from the journal stays on its turn's account, with no more access", () => {
  const log = history(db, project.root, workspace);
  Object.assign(threads[0], {
    provider: "codex",
    model: "gpt",
    access: "full-access",
    sessionId: "old",
  });
  const switched: Job = {
    ...job,
    provider: "claude",
    account: "work",
    access: "approval-required",
  };
  log.start(switched).append({ type: "session", value: "work-session" });
  const same = structuredClone(threads);
  expect(log.recover(threads, owner)[0]).toMatchObject({
    provider: "claude",
    account: "work",
    model: "",
    access: "approval-required",
    sessionId: "work-session",
  });
  // Only the mode was changed, and the change was not saved.
  Object.assign(same[0], { provider: "claude", account: "work", model: "opus" });
  expect(log.recover(same, owner)[0]).toMatchObject({ model: "opus", access: "approval-required" });
  // Settings that were saved with the turn or after it stand.
  threads[0].access = "full-access";
  expect(log.recover(threads, owner)[0]).toMatchObject({ account: "work", access: "full-access" });
});
test("a mode that was changed during a turn keeps that turn's session", () => {
  const log = history(db, project.root, workspace);
  const turn = log.start({ ...job, access: "full-access" });
  turn.append({ type: "session", value: "same-session" });
  turn.finish({ type: "end", value: "" }, "completed", "", []);
  const saved = log.recover(threads, owner);
  Object.assign(saved[0], { access: "approval-required", sessionId: undefined });
  expect(log.recover(saved, owner)[0]).toMatchObject({
    access: "approval-required",
    sessionId: "same-session",
  });
});
test("a message rebuilt from the journal still starts the session that /clear asked for", () => {
  const log = history(db, project.root, workspace);
  threads[0].fresh = true;
  const turn = log.start({ ...job, fresh: true });
  turn.append({ type: "status", value: NEW_SESSION });
  turn.append({ type: "session", value: "second" });
  const thread = log.recover(threads, owner)[0];
  expect(thread.messages.findLast((message) => message.role === "user")).toMatchObject({
    text: "Explain",
    fresh: true,
  });
  expect(thread).toMatchObject({ sessionId: "second" });
  expect(thread.fresh).toBeUndefined();
});

test("an interrupted first turn of an imported thread goes on in its own session", () => {
  const log = history(db, project.root, workspace);
  threads[0].sessionId = "original";
  threads[0].forkSession = true;
  log.start({ ...job, sessionId: "original" });
  expect(log.recover(threads, owner)[0]).toMatchObject({ sessionId: "original", forkSession: true });
  log
    .start({ ...job, turnId: "turn-2", sessionId: "original" })
    .append({ type: "session", value: "copy" });
  const [recovered] = log.recover(threads, owner);
  expect(recovered.sessionId).toBe("copy");
  expect(recovered.forkSession).toBeUndefined();
});
test("recovers partial client writes exactly once and pages long streams", async () => {
  const log = history(db, project.root, workspace);
  const turn = log.start(job);
  threads[0].messages.push(
    { role: "user", turnId: job.turnId, text: "Explain" },
    { role: "assistant", turnId: job.turnId, text: "partial" },
  );
  db.transaction(() => {
    for (let i = 0; i < 501; i++) turn.append({ type: "text", value: "x" });
  })();
  turn.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  expect(log.turnEvents(job.id, "turn-1")).toHaveLength(500);
  const replay = await new Response(log.follow(job.id, "turn-1")).text();
  const events = replay
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(events).toHaveLength(502);
  expect(events.at(-1).type).toBe("end");
  expect(events.filter((event) => event.type === "text")).toHaveLength(501);
  log.acknowledge(threads); // A partial response persisted after run completion must still replay.
  const thread = log.recover(log.recover(threads, owner), owner)[0];
  expect(thread.messages.filter((m) => m.turnId === job.turnId)).toHaveLength(2);
  expect(thread.messages.at(-1)?.text).toBe("x".repeat(501));
});
test("a rejected terminal transaction ends waiting followers and retries the interruption on close", async () => {
  const log = history(db, project.root, workspace);
  const turn = log.start(job);
  turn.baseline({ files: new Map(), paths: new Set(), incomplete: false });
  const reader = log.follow(job.id, turn.id).getReader();
  turn.append({ type: "text", value: "partial" });
  expect((await reader.read()).done).toBeFalse();
  const waiting = reader.read();
  db.run(
    "CREATE TRIGGER reject_terminal BEFORE UPDATE OF status ON turns BEGIN SELECT RAISE(ABORT, 'blocked status'); END",
  );
  expect(() => turn.finish({ type: "end", value: "" }, "completed", "done", [])).toThrow(
    "blocked status",
  );
  turn.fail();
  expect(JSON.parse(new TextDecoder().decode((await waiting).value))).toMatchObject({ type: "error" });
  expect((await reader.read()).done).toBeTrue();
  expect(log.activeTurns()).toEqual([]);
  expect(log.turns(job.id)[0].status).toBe("interrupted");
  expect(log.recover(threads, owner)[0].messages.at(-1)?.role).toBe("error");
  expect(log.turnEvents(job.id, turn.id).map(({ event }) => event.type)).toEqual(["text"]);
  db.run("DROP TRIGGER reject_terminal");
  log.close();
  expect(db.query("SELECT status FROM turns").get()).toEqual({ status: "interrupted" });
  expect(db.query("SELECT 1 FROM turnBaselines").get()).toBeTruthy();
  const next = history(db, project.root, workspace);
  expect(next.turnEvents(job.id, turn.id).map(({ event }) => event.type)).toEqual(["text", "error"]);
  expect(next.cutShort()).toEqual([]);
});

test("a failed completion immediately persists an interruption when SQLite allows it", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const log = historyAdapter(yield* TurnJournal);
      const turn = log.start(job);
      db.run(
        "CREATE TRIGGER reject_complete BEFORE UPDATE OF status ON turns WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT, 'no completion'); END",
      );
      expect(() => turn.finish({ type: "end", value: "" }, "completed", "", [])).toThrow(
        "no completion",
      );
      expect(db.query("SELECT status FROM turns").get()).toEqual({ status: "interrupted" });
      expect(log.turnEvents(job.id, turn.id).map(({ event }) => event.type)).toEqual(["error"]);
      const later = log.start({ ...job, turnId: "turn-2" });
      turn.fail();
      expect(log.activeTurns().map((row) => row.id)).toEqual([later.id]);
      later.fail();
      expect(log.activeTurns()).toEqual([]);
    }).pipe(Effect.provide(TurnJournal.layer(db, project.root, workspace))),
  );
});

test("interrupting a snapshot joins its in-flight workspace reader", async () => {
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: project.root }).exitCode).toBe(0);
  const entered = Promise.withResolvers<void>();
  let released = false;
  workspace.effects.readCheckpointBatch = () =>
    Effect.gen(function* () {
      entered.resolve();
      return yield* Effect.never;
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          released = true;
        }),
      ),
    );
  const fiber = Effect.runFork(snapshotEffect(project.root, workspace, new AbortController().signal));
  await entered.promise;
  await Effect.runPromise(Fiber.interrupt(fiber));
  expect(released).toBeTrue();
});

test("closing the journal flushes unread event pages and interruption before the database closes", async () => {
  const log = history(db, project.root, workspace);
  const turn = log.start(job);
  const stream = log.follow(job.id, "turn-1");
  db.transaction(() => {
    for (let i = 0; i < 1001; i++) turn.append({ type: "text", value: String(i) });
  })();
  log.close();
  db.close();
  const events = (await new Response(stream).text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(events).toHaveLength(1002);
  expect(events.at(-2)).toEqual({ type: "text", value: "1000" });
  expect(events.at(-1).value).toContain("Interrupted when the workspace closed");
});
test("a turn the app cut short is known until a saved state holds it, unless the user had stopped it", () => {
  const log = history(db, project.root, workspace);
  const stopped = threads[1].id;
  for (const id of [job.id, stopped])
    log.start({ ...job, id }).append({ type: "session", value: "session-" + id });
  log.close(new Set([stopped]));
  const next = history(db, project.root, workspace);
  const restored = next.recover(threads, owner);
  expect(next.cutShort()).toMatchObject([
    { thread: job.id, id: "turn-1", session: "session-" + job.id, turns: [{ id: "turn-1" }] },
  ]);
  expect(restored.find((t) => t.id === stopped)?.messages.at(-1)).toMatchObject({
    role: "error",
    stoppedByUser: true,
  });
  next.acknowledge(restored);
  expect(next.cutShort()).toEqual([]);
});
test("keeps what each tool call changed beside the replayed events, without credentials", () => {
  const log = history(db, project.root, workspace);
  const turn = log.start(job);
  const file = (path: string, patch: string) => ({ path, status: "M" as const, patch });
  const patches = (step: string, ...files: ReturnType<typeof file>[]) =>
    turn.append({ type: "patches", value: { step, files } });
  patches("one", file("src/a.ts", "first"));
  patches("two", file("C:\\w\\.env.local", "TOKEN"), file("big.ts", "x".repeat(600 * 1024)));
  patches("three", file("src/a.ts", "third"));
  expect(log.turnPatches(job.id, "turn-1").map(({ step }) => step)).toEqual(["one", "two", "three"]);
  expect(log.turnPatches(job.id, "turn-1")[1].files.map(({ patch }) => patch)).toEqual([null, null]);
  expect(log.turnEvents(job.id, "turn-1")).toEqual([]);
  forgetTurns(db, project.root, job.id);
  expect(log.turnPatches(job.id, "turn-1")).toEqual([]);
});
test("checkpoints respect ignore rules, retain dirty baselines and reject stale restores", async () => {
  const cwd = project.root;
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd }).exitCode).toBe(0);
  await Bun.write(join(cwd, ".gitignore"), "ignored.txt\n");
  const signal = new AbortController().signal;
  const baseline = await snapshot(cwd, workspace, signal);
  const path = "src/project.ts";
  const old = (await workspace.read(path)).text;
  await Bun.write(join(cwd, path), "changed");
  await Bun.write(join(cwd, "ignored.txt"), "ignored");
  await Bun.write(join(cwd, ".env.local"), "ignored");
  await Bun.write(join(cwd, "new.ts"), "new");
  await rm(join(cwd, "src/search.ts"));
  const after = await snapshot(cwd, workspace, signal);
  const review = changes(baseline!, after!);
  expect(review.files.map((f) => f.path).sort()).toEqual(["new.ts", "src/project.ts", "src/search.ts"]);
  const log = history(db, project.root, workspace);
  const turn = log.start({ ...job, access: "full-access" });
  turn.finish({ type: "end", value: "" }, "completed", review.coverage, review.files);
  expect(log.turnChanges(job.id, "turn-1")).toHaveLength(3);
  const restore = (target: "before" | "after") => log.restoreCheckpoint(job.id, "turn-1", null, target);
  expect(() => log.restoreCheckpoint("missing", "turn-1", null, "before")).toThrow("No matching");
  expect(() => restore("after")).toThrow("No matching restore");
  const pending = log.start({ ...job, id: "another" });
  expect(() => restore("before")).toThrow("active turns");
  pending.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  await Bun.write(join(cwd, path), "external");
  expect(() => restore("before")).toThrow("Conflict");
  expect(log.turnChanges(job.id, "turn-1").some((row) => row.restored)).toBeFalse();
  expect((await workspace.read("new.ts")).text).toBe("new");
  await Bun.write(join(cwd, path), "changed");
  expect(restore("before")).toBeTrue();
  expect(log.turnChanges(job.id, "turn-1").every((row) => row.restored)).toBeTrue();
  expect(await Bun.file(join(cwd, "new.ts")).exists()).toBeFalse();
  expect((await workspace.read("src/search.ts")).text).toContain("searchProjects");
  expect((await workspace.read(path)).text).toBe(old);
  expect(restore("after")).toBeTrue();
  expect(log.turnChanges(job.id, "turn-1").some((row) => row.restored)).toBeFalse();
  expect((await workspace.read("new.ts")).text).toBe("new");
  expect(await Bun.file(join(cwd, "src/search.ts")).exists()).toBeFalse();
  expect((await workspace.read(path)).text).toBe("changed");
  const restoreOne = (path: string) => log.restoreCheckpoint(job.id, "turn-1", path, "before");
  expect(() => restoreOne("not-recorded.ts")).toThrow("No matching checkpoint");
  expect(() =>
    history(db, "other", workspace).restoreCheckpoint(job.id, "turn-1", path, "before"),
  ).toThrow("No matching checkpoint");
  restoreOne("src/search.ts");
  expect((await workspace.read("src/search.ts")).text).toContain("searchProjects");
  restoreOne(path);
  expect((await workspace.read(path)).text).toBe(old);
  await Bun.write(join(cwd, path), "newer changes");
  expect(() => restoreOne(path)).toThrow("Conflict");
  expect((await workspace.read(path)).text).toBe("newer changes");
});
test("recreation retains ordinary file permissions through restore, undo and restart", async () => {
  const path = "run.sh";
  const file = join(project.root, path);
  const script = "#!/bin/sh\nexit 0\n";
  const uploaded = { text: script, version: "fixture", mode: 0o4700 };
  const absent = { files: new Map(), paths: new Set<string>(), incomplete: false };
  const present = { files: new Map([[path, uploaded]]), paths: new Set([path]), incomplete: false };
  const deleted = changes(present, absent);
  const log = history(db, project.root, workspace);
  log.start(job).finish({ type: "end", value: "" }, "completed", deleted.coverage, deleted.files);
  db.close();
  db = new Database(project.database);
  const reopened = history(db, project.root, workspace);
  expect(reopened.turnChanges(job.id, "turn-1")[0].createMode).toBe(0o700);
  reopened.restoreCheckpoint(job.id, "turn-1", path, "before");
  expect(await Bun.file(file).text()).toBe(script);
  if (process.platform !== "win32") expect((await Bun.file(file).stat()).mode & 0o7777).toBe(0o700);
  const created = changes(absent, present);
  reopened
    .start({ ...job, turnId: "turn-2" })
    .finish({ type: "end", value: "" }, "completed", created.coverage, created.files);
  reopened.restoreCheckpoint(job.id, "turn-2", path, "before");
  expect(await Bun.file(file).exists()).toBeFalse();
  reopened.restoreCheckpoint(job.id, "turn-2", path, "after");
  expect(await Bun.file(file).text()).toBe(script);
  if (process.platform !== "win32") expect((await Bun.file(file).stat()).mode & 0o7777).toBe(0o700);
});
test("finishing a partial batch ignores later edits to files already restored", async () => {
  const log = history(db, project.root, workspace);
  const paths = ["src/project.ts", "src/search.ts"];
  const files = await Promise.all(
    paths.map(async (path) => {
      const { text, version } = await workspace.read(path);
      return { path, before: "original", after: text, version };
    }),
  );
  const turn = log.start({ ...job, access: "full-access" });
  turn.finish({ type: "end", value: "" }, "completed", "Recorded files", files);
  log.restoreCheckpoint(job.id, "turn-1", paths[0], "before");
  await Bun.write(join(project.root, paths[0]), "later edit");
  const remaining = log.previewCheckpoint(job.id, "turn-1", null, "before");
  expect(remaining).toEqual([paths[1]]);
  log.restoreCheckpoint(job.id, "turn-1", null, "before", remaining);
  expect((await workspace.read(paths[0])).text).toBe("later edit");
  expect((await workspace.read(paths[1])).text).toBe("original");
  expect(() => log.restoreCheckpoint(job.id, "turn-1", null, "after")).toThrow("Conflict");
  expect((await workspace.read(paths[1])).text).toBe("original");
});
test("Undo all leaves independently reverted, recreated and removed files alone", async () => {
  const log = history(db, project.root, workspace);
  const edited = await workspace.read("src/search.ts");
  const reverted = await workspace.read("src/project.ts");
  await Bun.write(join(project.root, "external.txt"), "back");
  const turn = log.start({ ...job, access: "full-access" });
  turn.finish({ type: "end", value: "" }, "completed", "Recorded files", [
    { path: "src/search.ts", before: "previous", after: edited.text, version: edited.version },
    { path: "src/project.ts", before: reverted.text, after: "agent", version: null },
    { path: "external.txt", before: "back", after: null, version: null },
    { path: "already-gone.ts", before: null, after: "agent", version: null },
  ]);
  const writes = log.previewCheckpoint(job.id, "turn-1", null, "before");
  expect(writes).toEqual(["src/search.ts"]);
  expect(() => log.restoreCheckpoint(job.id, "turn-1", null, "before", [])).toThrow("changed");
  expect(await workspace.read("src/search.ts")).toEqual(edited);
  log.restoreCheckpoint(job.id, "turn-1", null, "before", writes);
  expect((await workspace.read("src/search.ts")).text).toBe("previous");
  db.close();
  db = new Database(project.database);
  const reopened = history(db, project.root, workspace);
  expect(reopened.previewCheckpoint(job.id, "turn-1", null, "after")).toEqual(writes);
  expect(() => reopened.restoreCheckpoint(job.id, "turn-1", "external.txt", "after")).toThrow(
    "No matching restore",
  );
  reopened.restoreCheckpoint(job.id, "turn-1", null, "after");
  expect(await workspace.read("src/search.ts")).toEqual(edited);
  expect(await workspace.read("src/project.ts")).toEqual(reverted);
  expect((await workspace.read("external.txt")).text).toBe("back");
  expect(await Bun.file(join(project.root, "already-gone.ts")).exists()).toBeFalse();
});
test("forgetting an interrupted restore excludes an independent revert from Undo and invalidates stale confirmations", async () => {
  const path = "src/project.ts";
  const log = history(db, project.root, workspace);
  const after = await workspace.read(path);
  const turn = log.start({ ...job, access: "full-access" });
  turn.finish({ type: "end", value: "" }, "completed", "Recorded files", [
    { path, before: "previous", after: after.text, version: after.version },
  ]);
  db.run("INSERT INTO restoreIntents VALUES(?,?,?,?)", [project.root, job.id, "turn-1", path]);
  await Bun.write(join(project.root, path), "previous");
  expect(() => log.forgetPendingRestore("other", "turn-1", path)).toThrow("No matching");
  expect(() => log.restoreCheckpoint(job.id, "turn-1", null, "before", [], [])).toThrow(
    "history changed",
  );
  expect(log.forgetPendingRestore(job.id, "turn-1", path)).toBeTrue();
  expect(() => log.forgetPendingRestore(job.id, "turn-1", path)).toThrow("No matching");
  expect(() => log.restoreCheckpoint(job.id, "turn-1", null, "before", [], [path])).toThrow(
    "history changed",
  );
  expect(log.restoreCheckpoint(job.id, "turn-1", null, "before", [], [])).toBeTrue();
  expect(() => log.restoreCheckpoint(job.id, "turn-1", null, "after")).toThrow("No matching restore");
  expect((await workspace.read(path)).text).toBe("previous");
});
test("reclaims only recorded partial checkpoint writes after the writer exits", async () => {
  const path = "src/project.ts";
  const current = await workspace.read(path);
  const log = history(db, project.root, workspace);
  log
    .start({ ...job, access: "full-access" })
    .finish({ type: "end", value: "" }, "completed", "Recorded files", [
      { path, before: "previous", after: current.text, version: current.version },
    ]);
  const child = Bun.spawn([process.execPath, "-e", "process.exit(0)"]);
  await child.exited;
  const stage = (
    value: string,
    options: { replacement?: boolean; live?: boolean; other?: boolean } = {},
  ) => {
    const name = "." + crypto.randomUUID() + ".tmp";
    const file = join(project.root, "src", name);
    writeFileSync(file, value, { flag: "wx" });
    const st = lstatSync(options.replacement ? join(project.root, path) : file, { bigint: true });
    db.run("INSERT INTO checkpointStages VALUES(?,?,?,?,?,?,?,?)", [
      options.other ? "another scope" : project.root,
      job.id,
      "turn-1",
      path,
      name,
      `${st.dev}:${st.ino}:${st.birthtimeNs}`,
      "before",
      options.live ? process.pid : child.pid,
    ]);
    return Bun.file(file);
  };
  const partial = stage("prev"),
    complete = stage("previous"),
    edited = stage("other");
  const replacement = stage("prev", { replacement: true }),
    live = stage("prev", { live: true }),
    other = stage("prev", { other: true });
  const unrelated = join(project.root, "src", "." + crypto.randomUUID() + ".tmp");
  writeFileSync(unrelated, "prev", { flag: "wx" });
  db.close();
  db = new Database(project.database);
  const next = history(db, project.root, workspace);
  expect(await partial.exists()).toBeFalse();
  expect(await complete.exists()).toBeFalse();
  expect(await edited.text()).toBe("other");
  for (const file of [live, other, replacement, Bun.file(unrelated)])
    expect(await file.text()).toBe("prev");
  expect(await workspace.read(path)).toEqual(current);
  expect(db.query("SELECT name FROM checkpointStages").all()).toHaveLength(2);
  next.restoreCheckpoint(job.id, "turn-1", path, "before");
  expect((await workspace.read(path)).text).toBe("previous");
  next.restoreCheckpoint(job.id, "turn-1", path, "after");
  expect(await workspace.read(path)).toEqual(current);
  expect(db.query("SELECT name FROM checkpointStages").all()).toHaveLength(2);
});

test("retries a partially written checkpoint and undo after reopening without rewriting completed files", async () => {
  const file = join(project.root, "src/project.ts");
  const pending = join(project.root, "src/search.ts");
  const first = await workspace.read("src/project.ts");
  const second = await workspace.read("src/search.ts");
  const log = history(db, project.root, workspace);
  const turn = log.start({ ...job, access: "full-access" });
  turn.finish({ type: "end", value: "" }, "completed", "Recorded files", [
    { path: "src/project.ts", before: "previous", after: first.text, version: first.version },
    { path: "src/search.ts", before: null, after: second.text, version: second.version },
    { path: "deleted.ts", before: "recovered", after: null, version: null },
  ]);
  // The process persisted its intent, wrote two files and died before the final marks.
  for (const path of ["src/project.ts", "src/search.ts", "deleted.ts"])
    db.run("INSERT INTO restoreIntents VALUES(?,?,?,?)", [project.root, job.id, "turn-1", path]);
  await Bun.write(file, "previous");
  await Bun.write(join(project.root, "deleted.ts"), "recovered");
  const modified = await Bun.file(file).stat();
  db.close();
  db = new Database(project.database);
  const reopened = history(db, project.root, workspace);
  const apply = (target: "before" | "after") =>
    reopened.restoreCheckpoint(job.id, "turn-1", null, target);
  expect(reopened.turnChanges(job.id, "turn-1").every((row) => row.pendingRestore)).toBeTrue();
  expect(apply("before")).toBeTrue();
  expect(reopened.turnChanges(job.id, "turn-1").some((row) => row.pendingRestore)).toBeFalse();
  expect((await Bun.file(file).stat()).ino).toBe(modified.ino);
  expect((await Bun.file(file).stat()).mtimeMs).toBe(modified.mtimeMs);
  expect(await Bun.file(pending).exists()).toBeFalse();
  expect(reopened.turnChanges(job.id, "turn-1").every((row) => row.restored)).toBeTrue();
  // An interrupted undo may already have recreated one file. Another file may have drifted.
  await Bun.write(pending, second.text);
  await Bun.write(file, "unrelated edit");
  expect(() => apply("after")).toThrow("Conflict");
  expect(await Bun.file(file).text()).toBe("unrelated edit");
  expect(reopened.turnChanges(job.id, "turn-1").every((row) => row.restored)).toBeTrue();
  await Bun.write(file, "previous");
  expect(apply("after")).toBeTrue();
  expect(await workspace.read("src/project.ts")).toEqual(first);
  expect(await workspace.read("src/search.ts")).toEqual(second);
  expect(await Bun.file(join(project.root, "deleted.ts")).exists()).toBeFalse();
  expect(reopened.turnChanges(job.id, "turn-1").some((row) => row.restored)).toBeFalse();
});
test("recovers a first turn before the first state write, including tool status without granting access", () => {
  const log = history(db, project.root, workspace);
  const turn = log.start({ ...job, access: "full-access" });
  turn.append({ type: "session", value: "write-session" });
  turn.append({ type: "tool", value: { id: "edit", name: "edit", status: "running" } });
  turn.append({ type: "usage", value: { input: 4, output: 2 } });
  turn.append({ type: "goal", value: { objective: "Ship it", status: "paused" } });
  turn.append({ type: "tasks", value: [{ text: "Fix it", status: "running" }] });
  expect(log.activeTurns()[0].id).toBe(job.turnId!);
  log.close();
  const saved: Thread[] = [];
  const checkout = { ...owner, worktree: project.root + "-tree" };
  expect(log.recover(saved, checkout)).toBe(saved);
  expect(saved).toHaveLength(1);
  const recovered = saved[0];
  expect(recovered).toMatchObject({ id: job.id, ...checkout });
  expect(log.recover([], owner)[0].worktree).toBeUndefined();
  expect(recovered.access).toBe("approval-required");
  expect(recovered.sessionId).toBe("write-session");
  expect(recovered.messages[1].steps?.[0].status).toBe("interrupted");
  expect(recovered.messages[1].usage?.output).toBe(2);
  expect(recovered.messages[1].goal).toEqual({ objective: "Ship it", status: "paused" });
  expect(recovered.messages[1].tasks).toEqual([{ text: "Fix it", status: "running" }]);
});
test("rebuilds the review from a durable baseline after a workspace crash", async () => {
  const cwd = project.root;
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd }).exitCode).toBe(0);
  const log = history(db, cwd, workspace);
  const turn = log.start({ ...job, access: "full-access" });
  const before = await snapshot(cwd, workspace, new AbortController().signal);
  turn.baseline(before!);
  await Bun.write(join(cwd, "src/search.ts"), "partial edit");
  db.close();
  db = new Database(project.database);
  const reopened = history(db, cwd, workspace);
  await reopened.recoverCheckpoints(cwd);
  expect(reopened.turnChanges(job.id, job.turnId!)[0].after).toBe("partial edit");
  expect(reopened.turns(job.id)[0].coverage).toContain("next workspace open");
  expect(db.query("SELECT * FROM turnBaselines").all()).toHaveLength(0);
});
test("replay derives the first title from the user request without overwriting a rename", () => {
  const log = history(db, project.root, workspace);
  const thread = threads[0];
  thread.messages = [];
  thread.title = "New thread";
  const userText = "  Cafe\u0301  Test  \r\n" + "🌱".repeat(50);
  const turn = log.start({ ...job, userText });
  turn.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  const [named] = log.recover([thread], owner);
  expect(named.title).toBe("Cafe\u0301  Test");
  expect(thread).toMatchObject({ title: "New thread", messages: [] });
  expect(log.recover([{ ...named, title: "Manual title" }], owner)[0].title).toBe("Manual title");
});
test("replay clips a desktop title at 100 code points without an ellipsis", () => {
  const log = history(db, project.root, workspace);
  const title = "a".repeat(99) + "🌱";
  const turn = log.start({ ...job, userText: title + " after the limit" });
  turn.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  expect(log.recover([], owner)[0].title).toBe(title);
});
test("replay labels empty responses with or without a workspace check", () => {
  const log = history(db, project.root, workspace);
  for (const id of ["initial", "followup"]) {
    const turn = log.start({ ...job, turnId: id });
    if (id === "initial")
      turn.append({
        type: "tool",
        value: { id: "workspace-preparation:initial", name: "Preparing workspace", status: "completed" },
      });
    turn.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  }
  const replies = log.recover([], owner)[0].messages.filter((message) => message.role === "assistant");
  expect(replies.map((message) => message.text)).toEqual(["(empty response)", "(empty response)"]);
});
test("rebuilds answer boundaries from distinct first-seen tools, including late failures", () => {
  const log = history(db, project.root, workspace);
  const turn = log.start(job);
  const step = (id: string, status: "running" | "completed" | "failed") =>
    turn.append({ type: "tool", value: { id, name: "Read", status } });
  turn.append({ type: "text", value: "Checking", startsMessage: true, commentary: true });
  expect(log.recover([], owner)[0].messages.at(-1)?.answerStepIndex).toBeUndefined();
  step("workspace-preparation:one", "completed");
  turn.append({ type: "text", value: "\n\nfirst", startsMessage: true });
  step("early", "running");
  step("early", "running");
  turn.append({ type: "text", value: "\n\nfinal", startsMessage: true });
  step("late", "failed");
  step("early", "failed");
  turn.append({ type: "text", value: " part" });
  turn.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  db.close();
  db = new Database(project.database);
  const reply = history(db, project.root, workspace).recover([], owner)[0].messages.at(-1)!;
  expect(reply.text).toBe("final part");
  expect(reply.workMessages).toEqual([
    { stepIndex: 0, text: "Checking", commentary: true },
    { stepIndex: 1, text: "first" },
  ]);
  expect(reply.answerStepIndex).toBe(2);
  expect(reply.steps?.map((s) => s.id)).toEqual(["workspace-preparation:one", "early", "late"]);
  expect(reply.steps?.slice(reply.answerStepIndex).map((s) => s.id)).toEqual(["late"]);
});
test("keeps a superseded answer before later commentary at the same tool position", () => {
  const log = history(db, project.root, workspace);
  const turn = log.start(job);
  turn.append({ type: "text", value: "First", startsMessage: true });
  turn.append({ type: "text", value: "\n\nChecking", startsMessage: true, commentary: true });
  turn.append({ type: "text", value: " again", commentary: true });
  const active = log.recover([], owner);
  const live = active[0].messages.at(-1)!;
  expect(live.text).toBe("First");
  expect(live.answerWorkIndex).toBe(0);
  expect(live.workMessages).toEqual([{ stepIndex: 0, text: "Checking again", commentary: true }]);
  turn.append({ type: "tool", value: { id: "read", name: "Read", status: "completed" } });
  turn.append({ type: "text", value: "\n\n    code", startsMessage: true });
  turn.append({ type: "text", value: "\n\nNext paragraph." });
  turn.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  const reply = log.recover(active, owner)[0].messages.at(-1)!;
  expect(reply.text).toBe("    code\n\nNext paragraph.");
  expect(reply.answerStepIndex).toBe(1);
  expect(reply.answerWorkIndex).toBeUndefined();
  expect(reply.workMessages).toEqual([
    { stepIndex: 0, text: "First" },
    { stepIndex: 0, text: "Checking again", commentary: true },
  ]);
});
test("retains commentary without inventing an answer on success or interruption", () => {
  const log = history(db, project.root, workspace);
  const complete = log.start(job);
  const progress = {
    type: "text",
    value: "Looking up the file",
    startsMessage: true,
    commentary: true,
  } as const;
  complete.append(progress);
  complete.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  log.start({ ...job, turnId: "second" }).append(progress);
  db.close();
  db = new Database(project.database);
  const messages = history(db, project.root, workspace).recover([], owner)[0].messages;
  expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "error"]);
  for (const m of messages.filter((m) => m.role === "assistant")) {
    expect(m.text).toBe("");
    expect(m.answerStepIndex).toBeUndefined();
    expect(m.workMessages).toEqual([{ stepIndex: 0, text: progress.value, commentary: true }]);
  }
});
test("preserves a zero answer boundary across legacy text deltas and snapshot recovery", () => {
  const log = history(db, project.root, workspace);
  const turn = log.start(job);
  turn.append({ type: "text", value: "" });
  turn.append({ type: "text", value: "start" });
  turn.append({ type: "tool", value: { id: "late", name: "Read", status: "failed" } });
  turn.append({ type: "text", value: " end" });
  turn.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  threads[0].messages.push({
    role: "assistant",
    turnId: job.turnId,
    text: "stale",
    answerStepIndex: 1,
    workMessages: [{ stepIndex: 0, text: "old" }],
    answerWorkIndex: 0,
  });
  const reply = log
    .recover(threads, owner)[0]
    .messages.find((m) => m.turnId === job.turnId && m.role === "assistant")!;
  expect(reply.answerStepIndex).toBe(0);
  expect(reply.workMessages).toBeUndefined();
  expect(reply.answerWorkIndex).toBeUndefined();
  expect(reply.text).toBe("start end");
});
test("rebuilds text-only work details from provider events without inventing steps", () => {
  const log = history(db, project.root, workspace);
  const turn = log.start(job);
  turn.append({ type: "status", value: "running" });
  turn.append({ type: "status", value: "progress" });
  turn.append({ type: "text", value: "Hello" });
  turn.append({ type: "status", value: "done" });
  turn.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  const reply = log.recover([], owner)[0].messages.at(-1)!;
  expect(reply.providerStatuses).toEqual(["running", "done"]);
  expect(reply.steps).toEqual([]);
  expect(reply.text).toBe("Hello");
  expect(reply.finishedAt).toBeGreaterThanOrEqual(reply.createdAt!);
});
test("rebuilds the reasoning marker on tool turns without other lifecycle rows", () => {
  const log = history(db, project.root, workspace);
  const turn = log.start(job);
  turn.append({ type: "status", value: "running" });
  turn.append({ type: "status", value: "reasoning" });
  turn.append({ type: "tool", value: { id: "tool", name: "read", status: "completed" } });
  turn.append({ type: "status", value: "done" });
  turn.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  const reply = log.recover([], owner)[0].messages.at(-1)!;
  expect(reply.providerStatuses).toEqual(["reasoning"]);
  expect(reply.steps?.[0].name).toBe("read");
});

async function editingTurns(log: ReturnType<typeof history>, between?: () => Promise<unknown>) {
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: project.root }).exitCode).toBe(0);
  const signal = new AbortController().signal;
  const edits: Record<string, string>[] = [
    { "notes.md": "one" },
    { "notes.md": "two", "src/project.ts": "export type Project = { name: string };\n" },
    { "notes.md": "three", "extra.ts": "export {};\n" },
  ];
  for (const [i, files] of edits.entries()) {
    if (i === 2) await between?.();
    const before = await snapshot(project.root, workspace, signal);
    const turn = log.start({
      ...job,
      turnId: "turn-" + (i + 1),
      provider: "claude",
      access: "full-access",
      sessionId: i ? "session" : undefined,
    });
    turn.append({ type: "session", value: "session" });
    for (const [path, text] of Object.entries(files)) await Bun.write(join(project.root, path), text);
    turn.append({ type: "cursor", value: "tool-" + (i + 1) });
    turn.append({ type: "text", value: "Reply " + (i + 1) });
    turn.append({ type: "cursor", value: "head-" + (i + 1) });
    const review = changes(before!, (await snapshot(project.root, workspace, signal))!);
    turn.finish({ type: "end", value: "" }, "completed", review.coverage, review.files);
    threads[0].messages.push(
      { role: "user", turnId: "turn-" + (i + 1), text: "Explain" },
      { role: "assistant", turnId: "turn-" + (i + 1), text: "Reply " + (i + 1), finishedAt: 1 },
    );
  }
}
const read = async (path: string) => (await workspace.read(path)).text;
const statuses = (log: ReturnType<typeof history>) => log.turns(job.id).map((turn) => turn.status);

test("rewinding restores later turns newest first, pins the session head and survives a restart", async () => {
  const log = history(db, project.root, workspace);
  const original = await read("src/project.ts");
  await editingTurns(log);
  expect(log.turnEvents(job.id, "turn-2").map((row) => row.event.type)).toEqual([
    "session",
    "text",
    "end",
  ]);
  expect(() => log.rewindThread(job.id, "turn-2", true, { turns: ["turn-2"] })).toThrow(
    "conversation changed",
  );
  expect(() => log.rewindThread(job.id, "missing", true)).toThrow("Unknown turn");
  const other = log.start({ ...job, id: "another", turnId: "busy" });
  expect(() => log.rewindThread(job.id, "turn-2", true)).toThrow("active turns");
  expect(() => log.rewindThread("another", "busy", false)).toThrow("Finish or stop pending turns");
  other.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  expect(statuses(log)).toEqual(["completed", "completed", "completed"]);
  expect(await read("notes.md")).toBe("three");

  expect(
    log.rewindThread(job.id, "turn-2", true, { turns: ["turn-2", "turn-3"], sessionId: "session" }),
  ).toEqual({ removed: ["extra.ts"], resumeSessionAt: "head-1" });
  expect(await read("notes.md")).toBe("one");
  expect(await read("src/project.ts")).toBe(original);
  expect(await Bun.file(join(project.root, "extra.ts")).exists()).toBeFalse();
  expect(statuses(log)).toEqual(["rolled_back", "rolled_back", "completed"]);
  expect(() => log.rewindThread(job.id, "turn-2", false)).toThrow("Unknown turn");

  // The client never saved its shorter transcript.
  db.close();
  db = new Database(project.database);
  const next = history(db, project.root, workspace);
  threads[0].sessionId = "session";
  const own = (recovered: Thread[]) => recovered.find((t) => t.id === job.id)!;
  const reopen = (saved: Thread[]) => own(next.recover(structuredClone(saved), owner));
  const thread = reopen(threads);
  expect(thread.messages.flatMap((m) => m.turnId ?? [])).toEqual(["turn-1", "turn-1"]);
  expect(thread.sessionId).toBeUndefined();
  // The client saved it, but never acknowledged the removed turns.
  const saved = structuredClone(threads);
  saved[0].messages = saved[0].messages.filter((m) => m.turnId === "turn-1");
  saved[0].resumeSessionAt = "head-1";
  expect(own(next.recover(saved, owner))).toMatchObject({
    sessionId: "session",
    resumeSessionAt: "head-1",
    messages: [{ turnId: "turn-1" }, { turnId: "turn-1" }],
  });
  expect(statuses(next)).toEqual(["rolled_back", "rolled_back", "completed"]);

  // Rewound turns keep their review. Undo returns their files oldest first.
  expect(next.turnChanges(job.id, "turn-3").every((row) => row.restored)).toBeTrue();
  expect(next.restoreCheckpoint(job.id, "turn-2", null, "after")).toBeTrue();
  expect(next.restoreCheckpoint(job.id, "turn-3", null, "after")).toBeTrue();
  expect(await read("notes.md")).toBe("three");
  expect(await read("extra.ts")).toBe("export {};\n");

  // The app closed before the client cleared the cursor it had sent. The first turn
  // is still unacknowledged, and it must not clear a cursor from a later rewind.
  const sent = { ...job, provider: "claude", access: "full-access", sessionId: "session" } as const;
  Object.assign(own(saved), { provider: "claude", access: "full-access" });
  const failed = next.start({ ...sent, turnId: "turn-4", resumeSessionAt: "head-1" });
  failed.finish({ type: "error", value: "Provider did not start" }, "failed", "", []);
  expect(reopen(saved)).toMatchObject({
    sessionId: "session",
    resumeSessionAt: "head-1",
  });
  // The provider started and exited before it wrote a message. Its session still ends
  // at the removed turns, so the cursor has to be sent again.
  const died = next.start({ ...sent, turnId: "turn-5", resumeSessionAt: "head-1" });
  died.append({ type: "session", value: "session" });
  died.append({ type: "text", value: "Partial" });
  died.finish({ type: "error", value: "Provider exited with code 1" }, "failed", "", []);
  expect(reopen(saved)).toMatchObject({
    sessionId: "session",
    resumeSessionAt: "head-1",
  });
  const resumed = next.start({ ...sent, turnId: "turn-6", resumeSessionAt: "head-1" });
  resumed.append({ type: "session", value: "session" });
  resumed.append({ type: "text", value: "Reply 6" });
  resumed.append({ type: "cursor", value: "head-6" });
  // Still running when the app closed.
  const reopened = reopen(saved);
  expect(reopened.sessionId).toBe("session");
  expect(reopened.resumeSessionAt).toBeUndefined();
  expect(reopened.messages.at(-1)).toMatchObject({ turnId: "turn-6", text: "Reply 6" });
  resumed.finish({ type: "end", value: "" }, "completed", "", []);

  // A later rewind saved the cursor of that turn. Then a fresh session started and
  // exited before it wrote a message. The cursor belongs to the session it left behind.
  own(saved).resumeSessionAt = "head-6";
  expect(reopen(saved).resumeSessionAt).toBe("head-6");
  const fresh = next.start({ ...sent, sessionId: undefined, turnId: "turn-7" });
  fresh.append({ type: "session", value: "fresh" });
  fresh.finish({ type: "error", value: "Provider exited with code 1" }, "failed", "", []);
  const restarted = reopen(saved);
  expect(restarted.sessionId).toBe("fresh");
  expect(restarted.resumeSessionAt).toBeUndefined();
});
test("a conflicting edit refuses the file restore before any write and keeping files still rewinds", async () => {
  const log = history(db, project.root, workspace);
  await editingTurns(log);
  // Only the older turn conflicts. The newer turn must stay untouched as well.
  await Bun.write(join(project.root, "src/project.ts"), "edited by hand\n");
  expect(() => log.rewindThread(job.id, "turn-2", true)).toThrow("Conflict: src/project.ts");
  const unchanged = async () => {
    expect(await read("notes.md")).toBe("three");
    expect(await read("extra.ts")).toBe("export {};\n");
    expect(await read("src/project.ts")).toBe("edited by hand\n");
    expect(
      ["turn-2", "turn-3"]
        .flatMap((id) => log.turnChanges(job.id, id))
        .some((row) => row.restored || row.pendingRestore),
    ).toBeFalse();
  };
  await unchanged();
  expect(statuses(log)).toEqual(["completed", "completed", "completed"]);
  expect(db.query("SELECT * FROM restoreIntents").all()).toHaveLength(0);
  expect(db.query("SELECT * FROM checkpointStages").all()).toHaveLength(0);

  // Another session has no message to resume at.
  expect(log.rewindThread(job.id, "turn-3", false, { turns: ["turn-3"], sessionId: "other" })).toEqual({
    removed: [],
  });
  expect(log.rewindThread(job.id, "turn-2", false, { turns: ["turn-2"], sessionId: "session" })).toEqual(
    { removed: [], resumeSessionAt: "head-1" },
  );
  await unchanged();
  expect(statuses(log)).toEqual(["rolled_back", "rolled_back", "completed"]);
  expect(log.rewindThread(job.id, "turn-1", false, { turns: ["turn-1"], sessionId: "session" })).toEqual(
    { removed: [] },
  );
  expect(log.recover(structuredClone(threads), owner)[0].messages.some((m) => m.turnId)).toBeFalse();
});
test("only a completed newest kept turn with a recorded message can be resumed at", async () => {
  const log = history(db, project.root, workspace);
  await editingTurns(log);
  const sent = { ...job, provider: "claude", access: "read-only", sessionId: "session" } as const;
  const rewind = (turn: string) =>
    log.rewindThread(job.id, turn, false, { turns: [turn], sessionId: "session" });
  // Stopped during a tool. Its last message is a tool call without a result.
  const stopped = log.start({ ...sent, turnId: "turn-4" });
  stopped.append({ type: "session", value: "session" });
  stopped.append({ type: "cursor", value: "tool-4" });
  stopped.finish({ type: "error", value: "Stopped" }, "interrupted", "Read-only turn.", []);
  // Completed without a recorded message, like a turn from before cursors were recorded.
  const legacy = log.start({ ...sent, turnId: "turn-5" });
  legacy.append({ type: "session", value: "session" });
  legacy.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  const last = log.start({ ...sent, turnId: "turn-6" });
  last.append({ type: "cursor", value: "head-6" });
  last.finish({ type: "end", value: "" }, "completed", "Read-only turn.", []);
  // An older cursor would also drop the kept turns after it from the session.
  expect(rewind("turn-6")).toEqual({ removed: [] });
  expect(rewind("turn-5")).toEqual({ removed: [] });
  expect(rewind("turn-4")).toEqual({ removed: [], resumeSessionAt: "head-3" });
});
test("Codex can be resumed at a turn that was stopped", async () => {
  const log = history(db, project.root, workspace);
  const sent = { ...job, provider: "codex", access: "read-only", sessionId: "session" } as const;
  const stopped = log.start({ ...sent, turnId: "stopped" });
  stopped.append({ type: "cursor", value: "native-1" });
  stopped.finish({ type: "error", value: "Stopped" }, "interrupted", "Read-only turn.", []);
  log.start({ ...sent, turnId: "next" }).finish({ type: "end", value: "" }, "completed", "", []);
  expect(log.rewindThread(job.id, "next", false, { turns: ["next"], sessionId: "session" })).toEqual({
    removed: [],
    resumeSessionAt: "native-1",
  });
});
test("a restore that fails after a later turn was restored reports it and does not rewind", async () => {
  const log = history(db, project.root, workspace);
  await editingTurns(log);
  const restore = log.restoreCheckpoint;
  let calls = 0;
  log.restoreCheckpoint = (...args) => {
    if (++calls === 2) throw Error("Conflict: notes.md changed on disk");
    return restore(...args);
  };
  expect(() => log.rewindThread(job.id, "turn-2", true)).toThrow(
    "Conflict: notes.md changed on disk. The conversation was not rewound. Undo the files already restored in Turn history.",
  );
  expect(statuses(log)).toEqual(["completed", "completed", "completed"]);
  expect(log.turnChanges(job.id, "turn-3").every((row) => row.restored)).toBeTrue();
  expect(log.turnChanges(job.id, "turn-2").some((row) => row.restored)).toBeFalse();
  expect(await read("notes.md")).toBe("two");
  expect(await Bun.file(join(project.root, "extra.ts")).exists()).toBeFalse();
  expect(restore(job.id, "turn-3", null, "after")).toBeTrue();
  expect(await read("notes.md")).toBe("three");
  expect(await read("extra.ts")).toBe("export {};\n");
});
test("an edit between two rewound turns and an interrupted restore both refuse the whole rewind", async () => {
  const log = history(db, project.root, workspace);
  await editingTurns(log, () => Bun.write(join(project.root, "notes.md"), "two, edited"));
  expect(() => log.rewindThread(job.id, "turn-2", true)).toThrow(
    "Conflict: notes.md changed between turns",
  );
  expect(await read("notes.md")).toBe("three");
  expect(await read("extra.ts")).toBe("export {};\n");
  expect(log.turnChanges(job.id, "turn-3").some((row) => row.restored)).toBeFalse();
  db.run("INSERT INTO restoreIntents VALUES(?,?,?,?)", [project.root, job.id, "turn-3", "extra.ts"]);
  expect(() => log.rewindThread(job.id, "turn-3", true)).toThrow("interrupted restore");
  expect(await read("notes.md")).toBe("three");
  expect(statuses(log)).toEqual(["completed", "completed", "completed"]);
});
test("forgetting a thread leaves none of its text in the database and keeps other threads", async () => {
  const log = history(db, project.root, workspace);
  await editingTurns(log);
  const other = { ...job, id: threads[1].id, turnId: "other-1" };
  log.start(other).finish({ type: "end", value: "" }, "completed", "", []);
  forgetTurns(db, project.root, job.id);
  expect(log.turns(job.id)).toEqual([]);
  expect(log.turnEvents(job.id, "turn-1")).toEqual([]);
  expect(log.turnChanges(job.id, "turn-1")).toEqual([]);
  expect(log.turns(other.id)).toHaveLength(1);
  const tables = db
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .filter(({ name }) =>
      db.query(`SELECT 1 FROM pragma_table_info('${name}') WHERE name='thread'`).get(),
    );
  expect(tables.length).toBeGreaterThan(5);
  for (const { name } of tables)
    expect(db.query(`SELECT 1 FROM ${name} WHERE thread=?`).all(job.id), name).toEqual([]);
});
test("threads saved before permission modes load in the mode that grants no more", () => {
  const log = history(db, project.root, workspace);
  const saved = structuredClone(threads);
  const legacy: ["codex" | "claude", string][] = [
    ["codex", "read-only"],
    ["claude", "read-only"],
    ["codex", "workspace-write"],
    ["claude", "workspace-write"],
    ["claude", "auto"],
  ];
  legacy.forEach(([provider, access], i) => Object.assign(saved[i], { provider, access }));
  expect(log.recover(saved, owner).map((thread) => thread.access)).toEqual([
    "approval-required",
    "approval-required",
    // The same workspace sandbox Codex ran in before.
    "auto-accept-edits",
    // Claude asked before each edit, and only Supervised still does.
    "approval-required",
    "auto",
  ]);
});

test("closing the Effect layer interrupts an active turn and drains its follower before SQLite closes", async () => {
  const stream = await Effect.runPromise(
    Effect.gen(function* () {
      const journal = yield* TurnJournal;
      const turn = yield* journal.start(job);
      const stream = yield* journal.follow(job.id, turn.id);
      yield* turn.append({ type: "text", value: "in progress" });
      return stream;
    }).pipe(Effect.provide(TurnJournal.layer(db, project.root, workspace))),
  );
  const replay = (await new Response(stream).text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(replay.map(({ type }) => type)).toEqual(["text", "error"]);
  expect(replay[1].value).toContain("Interrupted");
  expect(history(db, project.root, workspace).turns(job.id)[0].status).toBe("interrupted");
});
