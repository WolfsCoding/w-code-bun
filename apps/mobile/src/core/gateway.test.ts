import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { createThread } from "@w-code/web/app/state";
import { attachTo, changeDraft, draftOf, dropDraft } from "./drafts";
import { attachFiles } from "./files";
import { Gateway, gatewayLayer, NetworkError, timed } from "./gateway";
import type { Answer, Events, Net, Request } from "./net";
import { overRelay } from "./relay";
import { openPhone } from "./phone";
import { openSession } from "./session";

const answer = (value: unknown, status = 200): Answer => ({
  status,
  text: async () => JSON.stringify(value),
  async *lines() {},
});
const computer = { id: "computer-1", label: "Desk", token: "secret", url: "https://desk.example" };

test("closing the phone during vault loading detaches taps and never connects late entries", async () => {
  const keys = Promise.withResolvers<string>();
  let detached = 0;
  let connections = 0;
  const phone = openPhone({
    name: "Phone",
    vault: {
      get: async (key) => (key === "computers" ? keys.promise : JSON.stringify(computer)),
      set: async () => {},
      remove: async () => {},
    },
    platform: {
      WebSocket,
      fetch: async () => {
        connections++;
        throw Error("offline");
      },
    },
    alerts: {
      onTap: () => () => {
        detached++;
      },
      hideWhile() {},
      address: async () => "",
      dismiss: async () => {},
    },
  });
  phone.close();
  phone.close();
  keys.resolve(JSON.stringify([computer.id]));
  await phone.loading;
  expect(detached).toBe(1);
  expect(phone.get().sessions).toEqual([]);
  expect(connections).toBe(0);
});

test("a timeout releases the request even when the response body ignores abort", async () => {
  let signal: AbortSignal | undefined;
  const layer = gatewayLayer({
    async request(request) {
      signal = request.signal;
      return { ...answer(null), text: () => new Promise<string>(() => {}) };
    },
    listen() {
      throw Error("unexpected socket");
    },
  });
  const read = Effect.gen(function* () {
    const gateway = yield* Gateway;
    const response = yield* gateway.request({ path: "/test" });
    return yield* response.text;
  });
  const error = await Effect.runPromise(
    timed(Effect.scoped(read), 15).pipe(Effect.flip, Effect.provide(layer)),
  );
  expect(error).toBeInstanceOf(NetworkError);
  expect(error.message).toContain("timed out");
  expect(signal?.aborted).toBeTrue();
});

test("aborting a relay handshake closes its socket and drops all callbacks", async () => {
  let closes = 0;
  let socket!: Socket;
  class Socket {
    onmessage: ((message: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor() {
      socket = this;
    }
    close() {
      closes++;
    }
  }
  const net = overRelay("https://relay.example", "A".repeat(43), Socket as unknown as typeof WebSocket);
  const controller = new AbortController();
  const result = net
    .request({ path: "/test", signal: controller.signal })
    .catch((error: unknown) => error);
  controller.abort();
  expect(await result).toBeInstanceOf(Error);
  expect(closes).toBe(1);
  expect(socket.onclose).toBeNull();
  expect(socket.onmessage).toBeNull();
  expect(socket.onerror).toBeNull();

  const events: number[] = [];
  const subscription = net.listen("/test", [], {
    open: () => events.push(1),
    message: () => events.push(2),
    close: (code) => events.push(code),
  });
  subscription.close();
  subscription.close();
  await Bun.sleep(0);
  expect(closes).toBe(2);
  expect(events).toEqual([]);

  const refused = net.request({ path: "/test" }).catch((error: Error) => error.message);
  socket.onmessage?.({ data: "broken" });
  expect(await refused).toContain("does not reach");
  expect(closes).toBe(3);
});

async function connected(
  handle: Net["request"],
  options: {
    clock?: TestClock.TestClock;
    persist?: Net["request"];
    ended?: () => void;
    withSteps?: boolean;
  } = {},
) {
  const thread = { ...createThread("codex", { project: "p" }), title: "Test" };
  if (options.withSteps)
    thread.messages.push({ role: "assistant", turnId: "previous", stepCount: 1, text: "" });
  const requests: Request[] = [];
  const sockets: Events[] = [];
  const closed: string[] = [];
  const ready = Promise.withResolvers<void>();
  const session = openSession(
    computer,
    {
      async request(input) {
        requests.push(input);
        switch (input.path) {
          case "/.well-known/w-code-bun":
            return answer({ id: computer.id, label: computer.label, protocol: 1 });
          case "/session":
            return answer({});
          case "/api/init":
            return answer({ projects: [{ id: "p", root: "/project" }], state: { threads: [thread] } });
          case "/api/sync":
            return answer({ added: [], patches: [], removed: [], activeTurns: [] });
          case "/api/persist":
            return options.persist?.(input) ?? answer(null);
          default:
            return handle(input);
        }
      },
      listen(path, _, events) {
        sockets.push(events);
        queueMicrotask(() => {
          events.open();
          ready.resolve();
        });
        return {
          send() {},
          close() {
            closed.push(path);
          },
        };
      },
    },
    { ended: options.ended ?? (() => {}), clock: options.clock },
  );
  await ready.promise;
  return { session, id: thread.id, requests, sockets, closed };
}

async function withClock(
  run: (clock: TestClock.TestClock, advance: (ms: number) => Promise<void>) => Promise<void>,
) {
  const scope = Scope.makeUnsafe();
  try {
    const clock = await Effect.runPromise(TestClock.make().pipe(Scope.provide(scope)));
    await run(clock, async (ms) => {
      await Effect.runPromise(clock.adjust(ms));
      // Allow the fake network's promises to deliver their responses.
      await Bun.sleep(0);
    });
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
}

test("losing only the live socket interrupts stalled submission headers and rejoins once on reconnect", () =>
  withClock(async (clock, advance) => {
    const started = Promise.withResolvers<AbortSignal>();
    const { session, id, requests, sockets } = await connected(
      async ({ path, signal }) => {
        if (path === "/api/run") {
          started.resolve(signal!);
          return new Promise<Answer>(() => {});
        }
        if (path !== "/api/follow") throw Error(path);
        return {
          ...answer(null),
          async *lines() {
            yield JSON.stringify({ type: "text", value: "from journal" });
            yield JSON.stringify({ type: "end" });
          },
        };
      },
      { clock },
    );
    try {
      const sent = session.send(id, "hello");
      const original = await started.promise;
      sockets[0].close(1006);
      await advance(999);
      expect(original.aborted).toBeTrue();
      expect(session.get().phase).toBe("offline");
      expect(requests.some(({ path }) => path === "/api/follow")).toBeFalse();
      await advance(1);
      expect(session.get().phase).toBe("ready");
      const turns = requests.filter(({ path }) => path === "/api/run" || path === "/api/follow");
      expect(turns.map(({ path }) => path)).toEqual(["/api/run", "/api/follow"]);
      expect(JSON.parse(String(turns[1].body))).toEqual({
        id,
        workspace: "/project",
        turnId: JSON.parse(String(turns[0].body)).turnId,
      });
      await sent;
      expect(session.get().threads[0].messages.map(({ text }) => text)).toEqual([
        "hello",
        "from journal",
      ]);
      expect(session.get().busy).toEqual({});
    } finally {
      session.close();
    }
  }));

for (const status of [401, 409]) {
  for (const action of ["call", "send", "turn preparation"] as const) {
    test(`HTTP ${status} preserves the typed refusal for ${action} and transitions the session once`, async () => {
      let ended = 0;
      const message = status === 401 ? "Access revoked" : "Reload this page";
      const { session, id, requests, closed } = await connected(
        async () => ({
          ...answer(null, status),
          text: async () => message,
        }),
        {
          withSteps: action === "turn preparation",
          ended: () => {
            ended++;
          },
        },
      );
      try {
        const result = await (
          action === "call" ? session.call("projects") : session.send(id, "hello")
        ).catch((error: unknown) => error);
        expect(result).toMatchObject({ _tag: "Refusal", status, message });
        await Bun.sleep(0);
        expect(ended).toBe(status === 401 ? 1 : 0);
        expect(session.get().phase).toBe(status === 401 ? "ended" : "ready");
        expect(closed).toHaveLength(1);
        expect(requests.filter(({ path }) => path === "/api/init")).toHaveLength(status === 401 ? 1 : 2);
        expect(requests.some(({ path }) => path === "/api/follow")).toBeFalse();
        if (action === "turn preparation") {
          expect(requests.some(({ path }) => path === "/api/turnSteps")).toBeTrue();
          expect(requests.some(({ path }) => path === "/api/run")).toBeFalse();
        }
      } finally {
        session.close();
      }
    });
  }
}

test("a failed save retries without another edit and rebuilds the payload with newer changes", () =>
  withClock(async (clock, advance) => {
    const writes: { title: string; pinned: boolean }[] = [];
    const response = Promise.withResolvers<Answer>();
    const { session, id } = await connected(async () => answer(null), {
      clock,
      async persist({ body }) {
        writes.push(JSON.parse(String(body))[0].threads[0]);
        if (writes.length === 1) throw Error("offline");
        if (writes.length === 2) return response.promise;
        return answer(true);
      },
    });
    try {
      session.place(id, { title: "renamed" });
      await advance(120);
      expect(writes).toHaveLength(1);
      await advance(500);
      expect(writes).toHaveLength(2);
      expect(writes[1].title).toBe("renamed");
      session.place(id, { pinned: true });
      response.resolve({ ...answer(null, 503), text: async () => "busy" });
      await advance(120);
      expect(writes[2]).toMatchObject({ title: "renamed", pinned: true });
      await advance(60_000);
      expect(writes).toHaveLength(3);
      expect(session.get().problem).toBe("");
    } finally {
      session.close();
    }
  }));

for (const [status, limit] of [
  [403, 1],
  [409, 2],
  [503, 4],
] as const) {
  test(`HTTP ${status} save failures are bounded, visible and cleared after a successful edit`, () =>
    withClock(async (clock, advance) => {
      let attempts = 0;
      let refused = true;
      const { session, id } = await connected(async () => answer(null), {
        clock,
        async persist() {
          attempts++;
          // Leave a regression finite even if every 409 immediately triggers another reload.
          return refused && attempts <= limit + 1
            ? { ...answer(null, status), text: async () => "cannot persist" }
            : answer(true);
        },
      });
      try {
        session.place(id, { title: "unsaved" });
        for (const ms of [120, 500, 1000, 2000, 60_000]) await advance(ms);
        expect(attempts).toBe(limit);
        expect(session.get().problem).toContain("cannot persist");
        expect(session.get().threads[0].title).toBe("unsaved");
        refused = false;
        session.place(id, { title: "saved" });
        await advance(120);
        expect(attempts).toBe(limit + 1);
        expect(session.get().problem).toBe("");
      } finally {
        session.close();
      }
    }));
}

test("dropping a draft interrupts the binary request and skips later files without affecting the session", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const { session, id, requests } = await connected(async ({ signal }) => {
    started.resolve(signal!);
    return new Promise<Answer>(() => {});
  });
  let reads = 0;
  const file = {
    name: "photo",
    image: "preview",
    size: 2,
    read: async () => {
      reads++;
      return Uint8Array.of(0, 1);
    },
  };
  try {
    const batch = attachTo(id, session, async () => [file, file]);
    const signal = await started.promise;
    expect(draftOf(id).copying).toBe(0);
    dropDraft(id);
    changeDraft(id, { text: "replacement" });
    await batch;
    expect(signal.aborted).toBeTrue();
    expect(reads).toBe(1);
    expect(requests.filter(({ path }) => path.startsWith("/api/attach?"))).toHaveLength(1);
    expect(draftOf(id)).toEqual({ text: "replacement", files: [], problem: "" });
    expect(session.get().phase).toBe("ready");
  } finally {
    session.close();
    dropDraft(id);
  }
});

test("session close interrupts an inline read without falling back to an upload", async () => {
  const { session, requests } = await connected(async () => answer("/ignored"));
  const reading = Promise.withResolvers<void>();
  const bytes = Promise.withResolvers<Uint8Array<ArrayBuffer>>();
  const progress: number[] = [];
  const result = attachFiles(
    session,
    [
      {
        name: "short",
        size: 1,
        read: () => {
          reading.resolve();
          return bytes.promise;
        },
      },
    ],
    [],
    (value) => progress.push(value),
  ).then(
    () => "finished",
    () => "interrupted",
  );
  await reading.promise;
  session.close();
  expect(await result).toBe("interrupted");
  bytes.resolve(Uint8Array.of(0));
  expect(progress).toEqual([]);
  expect(requests.some(({ path }) => path.startsWith("/api/attach?"))).toBeFalse();
});

test("a lost submission response rejoins by turn id and close releases the reader without cancelling the host", async () => {
  const reading = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const { session, id, requests, closed } = await connected(async ({ path, signal }) => {
    if (path === "/api/run") throw Error("lost headers");
    if (path !== "/api/follow") throw Error(path);
    return {
      ...answer(null),
      async *lines() {
        try {
          yield JSON.stringify({ type: "text", value: "received once" });
          reading.resolve();
          await new Promise<void>((resolve) => signal!.addEventListener("abort", () => resolve()));
        } finally {
          released.resolve();
        }
      },
    };
  });
  try {
    await session.send(id, "hello");
    await reading.promise;
    const turns = requests.filter(({ path }) => path === "/api/run" || path === "/api/follow");
    expect(turns.map(({ path }) => path)).toEqual(["/api/run", "/api/follow"]);
    expect(JSON.parse(String(turns[1].body))).toEqual({
      id,
      workspace: "/project",
      turnId: JSON.parse(String(turns[0].body)).turnId,
    });
    expect(session.get().threads[0].messages.at(-1)?.text).toBe("received once");
  } finally {
    session.close();
  }
  await released.promise;
  expect(closed).toHaveLength(1);
  expect(requests.some(({ path }) => path === "/api/cancel")).toBeFalse();
});

test("workspace arguments, binary parts and refused launches preserve the adapter contract", async () => {
  const { session, id, requests } = await connected(async ({ path }) => {
    if (path === "/api/run") return { ...answer(null, 403), text: async () => "Not allowed" };
    if (path.startsWith("/api/attach?")) return answer("/uploaded");
    return answer([]);
  });
  try {
    await session.callIn("/worktree", "turns", id);
    const turns = requests.find(({ path }) => path === "/api/turns")!;
    expect(JSON.parse(String(turns.body))).toEqual(["/worktree", id]);
    const bytes = Uint8Array.of(0, 255, 1);
    const path = await session.upload(
      { name: "test file", size: 3, read: async (start, length) => bytes.slice(start, start + length) },
      2,
      () => {},
    );
    expect(path).toBe("/uploaded");
    const parts = requests.filter(({ path }) => path.startsWith("/api/attach?"));
    expect(parts.map(({ body }) => body)).toEqual([bytes.slice(0, 2), bytes.slice(2)]);
    expect(parts[1].path).toEndWith("name=test%20file&offset=2");
    expect(parts[1].headers?.["Content-Type"]).toBe("application/octet-stream");
    const result = await session.send(id, "denied").catch((error: Error) => error.message);
    expect(result).toBe("Not allowed");
    expect(session.get().threads[0].messages).toEqual([]);
    expect(session.get().busy).toEqual({});
    expect(requests.some(({ path }) => path === "/api/follow")).toBeFalse();
  } finally {
    session.close();
  }
});

test("resuming replaces the live socket and ignores a late revocation from the old connection", async () => {
  const { session, sockets, closed, requests } = await connected(async () => answer(null));
  try {
    session.pause();
    sockets[0].close(1006);
    expect(session.get().phase).toBe("offline");
    const ready = Promise.withResolvers<void>();
    session.watch(() => {
      if (session.get().phase === "ready") ready.resolve();
    });
    session.resume();
    await ready.promise;
    expect(sockets).toHaveLength(2);
    expect(closed).toHaveLength(1);
    const count = requests.length;
    sockets[0].message("changed");
    sockets[0].close(4001);
    expect(session.get().phase).toBe("ready");
    expect(requests).toHaveLength(count);
  } finally {
    session.close();
  }
});

test("closing a session interrupts outstanding calls and releases live and auxiliary sockets once", async () => {
  const pending = Promise.withResolvers<Answer>();
  const { session, requests, closed } = await connected(() => pending.promise);
  const extra = session.socket("/shell", { open() {}, message() {}, close() {} });
  const result = session.call("projects").then(
    () => "success",
    () => "interrupted",
  );
  session.close();
  session.close();
  extra.close();
  expect(await result).toBe("interrupted");
  expect(requests.find(({ path }) => path === "/api/projects")?.signal?.aborted).toBeTrue();
  expect(closed).toHaveLength(2);
  expect(closed).toContain("/shell");
  pending.resolve(answer([]));
});
