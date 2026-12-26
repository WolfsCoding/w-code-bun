import { expect, test } from "bun:test";
import type { Job, Project, State, Thread } from "@w-code/contracts";
import { kinds, packFrame, type Kind } from "@w-code/contracts/calls";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as TestClock from "effect/testing/TestClock";
import { connected, Disconnected, keepConnected, noAnswer, retryNow } from "./connection";
import { stateWriter } from "./persist";
import { followVersions, onChanges } from "./subscriptions";
import {
  callEffect,
  callInEffect,
  HostError,
  HostTransport,
  post,
  transportLayer,
  uploadFile,
} from "./transport";
import { followTurnEffect, runTurn } from "./turns";

const page = {
  page: "page",
  token: "access",
  signedOut() {},
  reload() {},
  open(): WebSocket {
    throw Error("Unexpected socket");
  },
  fetch(_url: string, _options: RequestInit): Promise<Response> {
    throw Error("Unexpected HTTP");
  },
};
const job = {
  id: "thread",
  workspace: "/root",
  turnId: "stable",
  prompt: "Hello",
  provider: "codex",
  model: "custom",
  account: "second",
  agentOptions: { custom: true },
  access: "approval-required",
} satisfies Job;
const turn = { id: job.id, turnId: job.turnId, workspace: job.workspace };
const encode = (text: string) => new TextEncoder().encode(text);
const line = (value: string) => JSON.stringify({ type: "text", value }) + "\n";
const ended = JSON.stringify({ type: "end", value: "complete" }) + "\n";

test("a dropped turn rejoins the same journal once, replaces partial output and never starts a second provider", async () => {
  const calls: unknown[] = [];
  let starts = 0;
  let answer = "";
  let resets = 0;
  const layer = Layer.succeed(HostTransport, {
    request(name, body) {
      calls.push([name, JSON.parse(String(body))]);
      if (name === "run") {
        starts++;
        let first = true;
        return Effect.succeed(
          new Response(
            new ReadableStream({
              pull(controller) {
                if (!first) return controller.error(Error("Connection dropped"));
                first = false;
                controller.enqueue(encode(line("First ")));
              },
            }),
          ),
        );
      }
      const bytes = encode(line("First ") + line("🌐") + ended);
      const split = bytes.indexOf(240) + 1;
      return Effect.succeed(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(bytes.slice(0, split));
              controller.enqueue(bytes.slice(split));
              controller.close();
            },
          }),
        ),
      );
    },
  });
  const result = await Effect.runPromise(
    runTurn(
      job,
      (event) => {
        if (event.type === "text") answer += event.value;
      },
      false,
      () => {
        resets++;
        expect(answer).toBe("First ");
        answer = "";
      },
    ).pipe(Effect.provide(layer)),
  );
  expect(calls).toEqual([
    ["run", job],
    ["follow", turn],
  ]);
  expect(starts).toBe(1);
  expect(resets).toBe(1);
  expect(answer).toBe("First 🌐");
  expect(result).toEqual({ type: "end", value: "complete" });
});

test("a lost acknowledgement probes before resubmitting and a reload never submits", async () => {
  const requests: string[] = [];
  const layer = Layer.succeed(HostTransport, {
    request(name) {
      requests.push(name);
      if (requests.length === 1) return Effect.fail(new Disconnected());
      if (name === "follow") return Effect.fail(new HostError("Unknown turn"));
      return Effect.succeed(new Response(ended));
    },
  });
  const run = (reload: boolean) =>
    Effect.runPromise(
      runTurn(
        job,
        () => {},
        reload,
        () => {},
      ).pipe(Effect.provide(layer)),
    );
  await run(false);
  expect(requests).toEqual(["run", "follow", "run"]);
  await expect(run(true)).rejects.toThrow("Unknown turn");
  expect(requests.at(-1)).toBe("follow");
});

test("workspace roots precede arguments, binary uploads retain byte offsets and progress", async () => {
  const requests: [string, RequestInit][] = [];
  const layer = transportLayer({
    ...page,
    async fetch(url, options) {
      requests.push([url, options]);
      return Response.json("/stored");
    },
  });
  const copied: number[] = [];
  const size = 8 * 1024 * 1024;
  const file = new File([new Uint8Array(size), new Uint8Array([0, 255])], "a & b");
  const path = await Effect.runPromise(
    Effect.gen(function* () {
      yield* callInEffect("/root", "read", "a.txt");
      return yield* uploadFile(file, (bytes) => copied.push(bytes));
    }).pipe(Effect.provide(layer)),
  );
  expect(path).toBe("/stored");
  expect(requests[0][1].body).toBe(JSON.stringify(["/root", "a.txt"]));
  expect(requests[0][1].headers).toMatchObject({
    authorization: "Bearer access",
    "x-w-code-page": "page",
  });
  expect(copied).toEqual([size, 2]);
  const parts = requests.slice(1).map(([url]) => new URL(url, "http://host").searchParams);
  expect(parts.map((part) => part.get("offset"))).toEqual(["0", String(size)]);
  expect(parts[0].get("upload")).toBe(parts[1].get("upload"));
  expect(parts[1].get("name")).toBe("a & b");
  expect(await (requests[2][1].body as Blob).bytes()).toEqual(new Uint8Array([0, 255]));
});

test("interrupting an upload after headers aborts a stalled acknowledgment without reporting progress", async () => {
  const reading = Promise.withResolvers<AbortSignal>();
  const copied: number[] = [];
  let released = false;
  const layer = transportLayer({
    ...page,
    async fetch(_url, options) {
      const signal = options.signal!;
      return new Response(
        new ReadableStream<Uint8Array>(
          {
            start(controller) {
              signal.addEventListener(
                "abort",
                () => {
                  released = true;
                  controller.error(signal.reason);
                },
                { once: true },
              );
            },
            pull() {
              reading.resolve(signal);
            },
          },
          { highWaterMark: 0 },
        ),
      );
    },
  });
  const fiber = Effect.runFork(
    uploadFile(new File(["a"], "a.txt"), (size) => copied.push(size)).pipe(Effect.provide(layer)),
  );
  const signal = await reading.promise;
  expect(signal.aborted).toBe(false);
  await Effect.runPromise(Fiber.interrupt(fiber));
  expect(signal.aborted).toBe(true);
  expect(released).toBe(true);
  expect(copied).toEqual([]);
});

test("host and proxy failures remain distinct, and interrupted HTTP releases its request", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const layer = transportLayer({
    ...page,
    async fetch(url, options) {
      if (url.endsWith("/busy")) return new Response("busy", { status: 503 });
      if (url.endsWith("/bad")) return new Response("invalid request", { status: 400 });
      started.resolve(options.signal!);
      return new Promise<Response>(() => {});
    },
  });
  const run = (name: string) => Effect.runPromise(post(name, []).pipe(Effect.provide(layer)));
  await expect(run("busy")).rejects.toBeInstanceOf(Disconnected);
  await expect(run("bad")).rejects.toThrow("invalid request");
  const fiber = Effect.runFork(callEffect("sync").pipe(Effect.provide(layer)));
  const signal = await started.promise;
  await Effect.runPromise(Fiber.interrupt(fiber));
  expect(signal.aborted).toBe(true);
});

test("interrupting a subscriber detaches its call only and closes the shared socket on disposal", async () => {
  const sent: unknown[] = [];
  let closed = 0;
  const received = Promise.withResolvers<void>();
  const socket = {
    readyState: WebSocket.OPEN,
    send(text: string) {
      const frame = JSON.parse(text);
      sent.push(frame);
      if (frame.call) {
        reply(frame.id, kinds.status, "200");
        reply(frame.id, kinds.part, line("part"));
      }
    },
    close() {
      closed++;
    },
  } as unknown as WebSocket;
  function reply(id: number, kind: Kind, data = "") {
    socket.onmessage!(new MessageEvent("message", { data: packFrame(id, kind, encode(data)).buffer }));
  }
  const runtime = ManagedRuntime.make(
    transportLayer({
      ...page,
      open() {
        queueMicrotask(() => reply(0, kinds.ready));
        return socket;
      },
    }),
  );
  try {
    const fiber = runtime.runFork(followTurnEffect(turn, () => received.resolve()));
    await received.promise;
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(sent).toEqual([{ id: 1, call: "follow", args: turn }, { id: 1 }]);
    expect(closed).toBe(0);
  } finally {
    await runtime.dispose();
  }
  expect(closed).toBe(1);
});

test("the two-minute save deadline interrupts a stalled write and releases the next snapshot", async () => {
  const next: State = {
    threads: [],
    current: null,
    installed: [],
    theme: "midnight",
    fontSize: 13,
    wordWrap: false,
  };
  const writer = stateWriter({ state: next }, () => {});
  const started = Deferred.makeUnsafe<void>();
  const signals: AbortSignal[] = [];
  const layer = Layer.succeed(HostTransport, {
    request(_name, _body, _type, signal) {
      signals.push(signal!);
      if (signals.length > 1) return Effect.succeed(Response.json(true));
      return Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never));
    },
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      const first = yield* Effect.forkChild(Effect.flip(writer.save(() => next, [])));
      yield* Deferred.await(started);
      const second = yield* Effect.forkChild(writer.save(() => next, []));
      yield* TestClock.adjust(119_999);
      expect(signals).toHaveLength(1);
      expect(signals[0].aborted).toBe(false);
      yield* TestClock.adjust(1);
      expect(yield* Fiber.join(first)).toBeInstanceOf(Disconnected);
      yield* Fiber.join(second);
      expect(signals[0].aborted).toBe(true);
      expect(signals).toHaveLength(2);
    }).pipe(Effect.provide(layer), Effect.provide(TestClock.layer())),
  );
});

test("a queued partial save retries the failed destination before deleting the source", async () => {
  const one = { id: "one", project: "a" } as Thread;
  const moved = { ...one, project: "b" };
  const writer = stateWriter({ state: { threads: [one] } as State }, () => {});
  const projects = ["a", "b"].map((id) => ({ id, root: "/" + id, name: id })) as Project[];
  const save = (thread: Thread) => writer.save(() => ({ threads: [thread] }) as State, projects);
  const started = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void>();
  const calls: unknown[] = [];
  let fail = false;
  const layer = Layer.succeed(HostTransport, {
    request(_name, body) {
      const [{ threads }, ids, partial, removed] = JSON.parse(String(body));
      calls.push([ids, threads, partial, removed]);
      if (!fail) return Effect.succeed(Response.json(true));
      fail = false;
      return Effect.gen(function* () {
        yield* Deferred.succeed(started, undefined);
        yield* Deferred.await(release);
        return yield* Effect.fail(new Disconnected());
      });
    },
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* save(one);
      calls.length = 0;
      fail = true;
      const first = yield* Effect.forkChild(Effect.result(save(moved)));
      yield* Deferred.await(started);
      const second = yield* Effect.forkChild(save(moved));
      yield* Effect.yieldNow;
      expect(calls).toHaveLength(1);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(second);
    }).pipe(Effect.provide(layer)),
  );
  expect(calls).toEqual([
    [["b"], [moved], true, []],
    [["a"], [], true, []],
    [["b"], [moved], true, []],
    [["a"], [], true, ["one"]],
  ]);
});

test("changes coalesce behind a read and cleanup interrupts both subscriptions and retries", async () => {
  let changed!: () => void;
  let stops = 0;
  let reads = 0;
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const fiber = Effect.runFork(
    onChanges(
      (notify) => {
        changed = notify;
        return () => {
          stops++;
        };
      },
      Effect.gen(function* () {
        if (++reads === 1) yield* Effect.promise(() => first.promise);
        else second.resolve();
      }),
    ),
  );
  changed();
  await Bun.sleep(0);
  changed();
  changed();
  first.resolve();
  await second.promise;
  await Effect.runPromise(Fiber.interrupt(fiber));
  changed();
  expect(stops).toBe(1);
  expect(reads).toBe(2);

  const attempts: number[] = [];
  const polling = Effect.runFork(
    followVersions(
      (seen) => {
        attempts.push(seen);
        return seen ? Effect.fail(Error("network")) : Effect.succeed({ version: 3 });
      },
      () => {},
    ),
  );
  await Effect.runPromise(Fiber.interrupt(polling));
  expect(attempts).toEqual([0, 3]);
});
test("reconnect replaces the live socket and stops the previous heartbeat and listeners", async () => {
  const events = new EventTarget();
  const sockets: EventTarget[] = [];
  let closed = 0;
  let stopped = 0;
  function open() {
    const socket = Object.assign(new EventTarget(), {
      close() {
        closed++;
      },
    });
    sockets.push(socket);
    return socket as unknown as WebSocket;
  }
  const stop = keepConnected(
    open,
    () => false,
    () =>
      Effect.never.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            stopped++;
          }),
        ),
      ),
    events,
  );
  try {
    sockets[0].dispatchEvent(new Event("open"));
    await Bun.sleep(0);
    noAnswer();
    await Bun.sleep(0);
    expect(closed).toBe(1);
    expect(stopped).toBe(1);
    const back = connected();
    retryNow();
    await Bun.sleep(0);
    expect(sockets).toHaveLength(2);
    sockets[1].dispatchEvent(new Event("open"));
    await back;
  } finally {
    stop();
  }
  events.dispatchEvent(new Event("online"));
  await Bun.sleep(0);
  expect(closed).toBe(2);
  expect(stopped).toBe(2);
  expect(sockets).toHaveLength(2);
});
