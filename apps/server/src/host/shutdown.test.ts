import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Effect } from "effect";
import { readdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fixture } from "@w-code/testing/fixture";
import { Git } from "@w-code/workspace/git";
import { Worktrees } from "@w-code/workspace/worktrees";
import { WorktreeRemovalService } from "@w-code/workspace/worktreeRemoval";
import type { Caller } from "../agents/agentServer";
import { startHost, type HostOptions } from "..";

let project: Awaited<ReturnType<typeof fixture>>;
let root: string;
let host: ReturnType<typeof startHost>;
beforeEach(async () => {
  project = await fixture();
  root = await realpath(project.root);
});
afterEach(async () => {
  await host?.close();
  await rm(project.profile, { recursive: true, force: true });
});
function open(options: Partial<HostOptions> = {}) {
  host = startHost({
    ...project,
    assets: resolve(import.meta.dir, "../../../../examples/frontend"),
    run: async () => {},
    ...options,
  });
}
const call = (method: string, args: unknown = []) =>
  fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
function takeLock() {
  using lock = new Database(project.database + ".lock");
  lock.run("BEGIN EXCLUSIVE");
}
function blocked() {
  const started = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const run = () =>
    Effect.gen(function* () {
      started.resolve();
      return yield* Effect.never;
    }).pipe(
      Effect.ensuring(
        Effect.promise(() => {
          closing.resolve();
          return release.promise;
        }),
      ),
    );
  return { run, started: started.promise, closing: closing.promise, release: release.resolve };
}

test("close joins blocked Git and rolls back an unfinished clone before unlocking", async () => {
  const git = blocked();
  const run = spyOn(Git.live, "run").mockImplementation(git.run);
  try {
    open();
    const request = call("cloneProject", ["local-repo", join(project.profile, "clone")]);
    await git.started;
    expect(run.mock.calls[0][1][0]).toBe("clone");
    const closed = host.close();
    await git.closing;
    expect(takeLock).toThrow("locked");
    git.release();
    await closed;
    takeLock();
    const response = await request;
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Workspace closed");
    expect(
      (await readdir(project.profile)).filter(
        (name) => name.startsWith(".wcb-clone-") || name === "clone",
      ),
    ).toEqual([]);
  } finally {
    git.release();
    run.mockRestore();
  }
});

test("close joins ahead and cleanup worktree recovery before unlocking", async () => {
  open();
  await host.close();
  {
    using db = new Database(project.database);
    db.run("INSERT INTO aheadWorktrees VALUES(?, ?)", [join(root, "future"), root]);
    db.run("INSERT INTO createdWorktrees VALUES(?, ?, 'topic', 'sha', 'identity', 0, NULL, NULL)", [
      join(root, "old"),
      root,
    ]);
  }
  const ahead = blocked();
  const cleanup = blocked();
  const drop = spyOn(Worktrees.live, "dropAhead").mockImplementation(ahead.run);
  const sweep = spyOn(WorktreeRemovalService.live, "sweep").mockImplementation(cleanup.run);
  try {
    open();
    await Promise.all([ahead.started, cleanup.started]);
    const closed = host.close();
    await Promise.all([ahead.closing, cleanup.closing]);
    expect(takeLock).toThrow("locked");
    ahead.release();
    cleanup.release();
    await closed;
    takeLock();
  } finally {
    ahead.release();
    cleanup.release();
    drop.mockRestore();
    sweep.mockRestore();
  }
});

test("an admitted Promise callback drains before the profile unlocks", async () => {
  const started = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const result = { version: 1, taken: [], problem: "" };
  open({
    snapShots: {
      configure() {},
      pause() {},
      async next() {
        started.resolve();
        await release.promise;
        return result;
      },
      close: closing.resolve,
    },
  });
  const request = call("snapShots", [0]);
  await started.promise;
  const closed = host.close();
  try {
    await closing.promise;
    await new Promise(setImmediate);
    expect(takeLock).toThrow("locked");
  } finally {
    release.resolve();
    await closed;
  }
  expect(await (await request).json()).toEqual(result);
  takeLock();
});

test("late credential writes cannot resume an MCP mutation on the closed database", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const erased = Promise.withResolvers<void>();
  let written = false;
  open({
    mcpSecrets: () => ({
      get: async () => null,
      async set() {
        started.resolve();
        await release.promise;
        written = true;
      },
      async delete() {
        if (written) erased.resolve();
      },
    }),
  });
  const request = call("saveMcpServer", [
    {
      name: "notes",
      transport: {
        type: "http",
        url: "https://notes.example/mcp",
        headers: [{ name: "X-Key", set: "fixture" }],
      },
    },
  ]);
  try {
    await started.promise;
    await host.close();
    takeLock();
    const response = await request;
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("MCP store was closed");
  } finally {
    release.resolve();
  }
  await erased.promise;
  using db = new Database(project.database, { readonly: true });
  expect(db.query("SELECT * FROM mcpServers").all()).toEqual([]);
});

test("close fences scheduled turns before a gateway shutdown yields to the stream reader", async () => {
  const began = Promise.withResolvers<void>();
  open({
    remote: {
      profile: project.profile,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => {
        throw Error("offline");
      },
    },
    async run({ signal }, emit) {
      emit({ type: "session", value: "active" });
      began.resolve();
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    },
  });
  const settings = {
    name: "Review",
    project: root,
    prompt: "Review",
    provider: "claude",
    model: "test",
    access: "auto-accept-edits",
    enabled: true,
    schedule: { kind: "interval", minutes: 30 },
  };
  const saved = await call("saveTask", [settings]);
  expect(saved.ok).toBeTrue();
  const { tasks } = await saved.json();
  expect((await call("runTask", [tasks[0].id])).ok).toBeTrue();
  await began.promise;
  await host.close();
  using db = new Database(project.database, { readonly: true });
  expect(db.query("SELECT outcome FROM scheduledRuns").all()).toEqual([{ outcome: "running" }]);
  expect(db.query("SELECT status FROM turns").all()).toEqual([{ status: "interrupted" }]);
});

const job = () => ({
  workspace: root,
  id: "thread",
  turnId: "turn",
  provider: "codex",
  access: "read-only",
  prompt: "wait",
});
test("shutdown preserves user Stop for the original stream and a follower", async () => {
  open({
    async run(_, emit) {
      emit({ type: "status", value: "waiting" });
      await new Promise(() => {});
    },
  });
  const original = await call("run", job());
  const follow = await call("follow", job());
  expect(await (await call("cancel", ["thread"])).json()).toBeTrue();
  await host.close();
  for (const stream of [original, follow]) {
    const end = (await stream.text()).trim().split("\n").at(-1)!;
    expect(JSON.parse(end)).toMatchObject({ type: "error", value: "Stopped", stoppedByUser: true });
  }
});

test("a failed terminal transaction releases followers and the thread for the next turn", async () => {
  const release = Promise.withResolvers<void>();
  open({
    async run(_, emit) {
      emit({ type: "status", value: "waiting" });
      await release.promise;
    },
  });
  const original = await call("run", job());
  const follow = await call("follow", job());
  using db = new Database(project.database);
  db.exec(
    "CREATE TRIGGER broken BEFORE UPDATE OF status ON turns WHEN NEW.status='completed' BEGIN SELECT RAISE(FAIL, 'cannot finish'); END",
  );
  release.resolve();
  expect(await original.text()).toContain("cannot finish");
  expect(await follow.text()).toContain("Could not save the end of this turn");
  expect(db.query("SELECT status FROM turns").get()).toEqual({ status: "interrupted" });
  db.exec("DROP TRIGGER broken");
  expect(await (await call("run", { ...job(), turnId: "next" })).text()).toContain('"type":"end"');
});

test("interrupting one approval releases the card without stopping the turn", async () => {
  const cancelled = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  open({
    async run({ ask }) {
      const request = new AbortController();
      const pending = (ask as Caller["ask"])(
        { id: "card", name: "Bash", detail: "bun test" },
        request.signal,
      );
      request.abort();
      await pending.catch(() => {});
      cancelled.resolve();
      await release.promise;
    },
  });
  const response = await call("run", job());
  await cancelled.promise;
  expect(await (await call("respond", ["thread", "card", { allow: true }])).json()).toBeFalse();
  release.resolve();
  const stream = await response.text();
  expect(stream).toContain('"type":"resolved"');
  expect(stream).toContain('"type":"end"');
});
