import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import type { WireEvent } from "@w-code/contracts";
import type { SnapShotEvents, SnapShotHost } from "@w-code/snapshots";
import { fixture } from "@w-code/testing/fixture";
import * as Effect from "effect/Effect";
import { realpath, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { startHost, type HostOptions } from "..";

type Host = ReturnType<typeof startHost>;

function withProfile(use: (options: HostOptions & { root: string }) => Promise<void>) {
  return Effect.runPromise(
    Effect.acquireUseRelease(
      Effect.promise(fixture),
      ({ root, database }) =>
        Effect.promise(async () =>
          use({
            root: await realpath(root),
            database,
            assets: resolve(import.meta.dir, "../../../../examples/frontend"),
            run: async () => {},
          }),
        ),
      ({ profile }) => Effect.promise(() => rm(profile, { recursive: true, force: true })),
    ),
  );
}

async function post(host: Host, method: string, args: unknown) {
  const response = await fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw Error(await response.text());
  return response;
}

// Hosts in one process share a lock. A second start by itself would miss a leaked reference.
function takeProfileLock(database: string) {
  using lock = new Database(database + ".lock", { readwrite: true });
  lock.run("BEGIN EXCLUSIVE");
}

const empty: SnapShotEvents = { version: 1, taken: [], problem: "" };
const capture: SnapShotHost = {
  configure() {},
  pause() {},
  next: async () => empty,
  close() {},
};

test("a startup failure after opening the profile releases it for the next host", () =>
  withProfile(async (options) => {
    let closed = 0;
    const snapShots = {
      ...capture,
      configure() {
        expect(() => takeProfileLock(options.database)).toThrow("locked");
        throw Error("Capture failed to initialize");
      },
      close() {
        closed++;
      },
    };
    expect(() => startHost({ ...options, snapShots })).toThrow("Capture failed to initialize");
    expect(closed).toBe(1);
    takeProfileLock(options.database);
    const host = startHost(options);
    try {
      expect(await (await post(host, "projects", [])).json()).toMatchObject([{ root: options.root }]);
    } finally {
      await host.close();
    }
    takeProfileLock(options.database);
  }));

test("concurrent and repeated closes drain an open request and release the profile once", () =>
  withProfile(async (options) => {
    const waiting = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<SnapShotEvents>();
    let closes = 0;
    let reentered: Promise<void> | undefined;
    const host: Host = startHost({
      ...options,
      snapShots: {
        ...capture,
        next() {
          waiting.resolve();
          return answer.promise;
        },
        close() {
          if (++closes === 1) reentered = host.close();
          answer.resolve(empty);
        },
      },
    });
    try {
      const request = post(host, "snapShots", [0]);
      await Promise.race([waiting.promise, request]);
      const closing = host.close();
      expect(host.close()).toBe(closing);
      await closing;
      expect(reentered).toBe(closing);
      expect(await (await request).json()).toEqual(empty);
      await host.close();
      expect(closes).toBe(1);
      takeProfileLock(options.database);
    } finally {
      answer.resolve(empty);
      await host.close();
    }
  }));

async function firstEvent(response: Response): Promise<WireEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of response.body!) {
    buffer += decoder.decode(chunk, { stream: true });
    const newline = buffer.indexOf("\n");
    // Leaving the loop cancels this subscriber.
    if (newline >= 0) return JSON.parse(buffer.slice(0, newline));
  }
  throw Error("The agent sent no events");
}

test("a disconnected turn can be followed and retried live and after restart without a second run", () =>
  withProfile(async (options) => {
    const disconnected = Promise.withResolvers<void>();
    const written = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const calls: AbortSignal[] = [];
    const run: HostOptions["run"] = async ({ signal }, emit) => {
      calls.push(signal);
      emit({ type: "text", value: "before" });
      await disconnected.promise;
      emit({ type: "text", value: "while away" });
      written.resolve();
      await finish.promise;
      signal.throwIfAborted();
      emit({ type: "text", value: "after" });
    };
    const key = { workspace: options.root, id: "thread", turnId: "turn" };
    const job = { ...key, provider: "codex", access: "read-only", prompt: "go", userText: "go" };
    const host = startHost({ ...options, run });
    let completed: string;
    try {
      const original = await post(host, "run", job);
      expect(await firstEvent(original)).toMatchObject({ type: "text", value: "before" });
      disconnected.resolve();
      await written.promise;
      const follower = await post(host, "follow", key);
      const retry = await post(host, "run", job);
      finish.resolve();
      completed = await follower.text();
      expect(await retry.text()).toBe(completed);
      expect(
        completed
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
      ).toMatchObject([
        { type: "text", value: "before" },
        { type: "text", value: "while away" },
        { type: "text", value: "after" },
        { type: "end" },
      ]);
      expect(calls.map((signal) => signal.aborted)).toEqual([false]);
    } finally {
      disconnected.resolve();
      finish.resolve();
      await host.close();
    }
    const reopened = startHost({ ...options, run });
    try {
      expect(await (await post(reopened, "run", job)).text()).toBe(completed);
      const turns = await post(reopened, "turns", [key.workspace, key.id]);
      expect(await turns.json()).toMatchObject([
        { id: key.turnId, status: "completed", userText: "go" },
      ]);
      expect(calls).toHaveLength(1);
    } finally {
      await reopened.close();
    }
  }));
