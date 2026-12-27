import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Fiber, Layer } from "effect";
import { memorySecrets } from "@w-code/connect/secrets";
import { HostControl } from "./control";
import { machineStore, type MachineDeps } from "./machines";
import { createRemote, RemoteAccess } from "./index";
import { createGateway } from "./gateway";
import { answerLine, startThereEffect } from "./reach";
import { PortForwards } from "./ports";
import { HostRelay } from "./viaRelay";
import { RelayServer, startRelay } from "./relay";
import { PairedDevices, Refused, remoteStore } from "./store";

function fixture() {
  const profile = mkdtempSync(join(tmpdir(), "w-code-remote-effect-"));
  const db = new Database(":memory:");
  const options = {
    profile,
    bind: { lan: "127.0.0.1", port: 0 },
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  };
  const deps: Parameters<typeof createRemote>[2] = {
    assets: profile,
    guests: { thread: () => undefined, title: () => undefined, changed() {} },
    outside: { serve: async () => new Response(), allows: () => false, blocked: true },
    ownPorts: () => [],
    upgrade: () => false,
    left() {},
    websocket: { message() {} },
    asset: async () => new Response(),
    call: async () => new Response(),
  };
  return {
    db,
    options,
    deps,
    [Symbol.dispose]() {
      db.close();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

test("devices use the same persistent identity and expire codes once across listeners", async () => {
  using f = fixture();
  const first = remoteStore(f.db);
  const paired = await Effect.runPromise(
    Effect.gen(function* () {
      const devices = yield* PairedDevices;
      const { code } = yield* devices.code;
      const paired = yield* devices.pair({ code }, "peer");
      const again = yield* Effect.flip(devices.pair({ code }, "peer"));
      expect(again).toBeInstanceOf(Refused);
      expect(again).toMatchObject({ status: 401 });
      return paired;
    }).pipe(Effect.provide(PairedDevices.fromStore(first))),
  );
  const reopened = remoteStore(f.db);
  expect(reopened.id).toBe(first.id);
  expect(reopened.publicKey).toBe(first.publicKey);
  expect(reopened.device(paired.token)).toEqual(paired.device);
});

test("remote close interrupts a pending network change before it can save settings or bind", async () => {
  using f = fixture();
  const called = Promise.withResolvers<AbortSignal>();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof f.options.exec>>>();
  const host = createRemote(
    f.db,
    {
      ...f.options,
      exec: (_command, _args, options) => {
        called.resolve(options!.signal!);
        return pending.promise;
      },
    },
    f.deps,
  );
  const change = host.access({ type: "network", mode: "lan" }).then(
    () => false,
    () => true,
  );
  const signal = await called.promise;
  await host.close();
  expect(signal.aborted).toBeTrue();
  expect(await change).toBeTrue();
  pending.resolve(await f.options.exec());
  await Bun.sleep(0);
  expect(host.port()).toBe(0);
  expect(remoteStore(f.db).settings().network).toBe("off");
  await host.close();
});

test("the gateway releases its loopback listener on scope exit", async () => {
  using f = fixture();
  const host = createRemote(f.db, f.options, f.deps);
  try {
    const { port } = await host.gatewayPort();
    expect(port).toBeGreaterThan(0);
    const response = await fetch("http://127.0.0.1:" + port + "/.well-known/w-code-bun");
    expect(await response.json()).toMatchObject({ id: remoteStore(f.db).id, protocol: 1 });
  } finally {
    await host.close();
  }
  expect(host.port()).toBe(0);
});

test("a failed relay candidate is released without replacing saved settings", async () => {
  using f = fixture();
  const events: string[] = [];
  const fake = Layer.succeed(HostRelay, {
    join: ({ url }) =>
      Effect.gen(function* () {
        events.push("open");
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            events.push("release");
          }),
        );
        const state = { url, state: "failed" as const, error: "relay unavailable" };
        return { state, settled: Effect.succeed(state) };
      }),
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      const remote = yield* RemoteAccess;
      const error = yield* Effect.flip(
        remote.access({ type: "relay", url: "https://fixture.invalid", key: "example" }),
      );
      expect(error.message).toBe("relay unavailable");
      expect(events).toEqual(["open", "release"]);
      expect(remoteStore(f.db).settings().relay).toBeUndefined();
    }).pipe(Effect.provide(RemoteAccess.layer(f.db, f.options, f.deps)), Effect.provide(fake)),
  );
  expect(events).toEqual(["open", "release"]);
});

test("an opted-in relay holds webhooks across host downtime and delivers to the same host", async () => {
  using f = fixture();
  const key = "webhook-test-key-only";
  const relay = startRelay({ accessKey: key, port: 0 });
  const received = Promise.withResolvers<string>();
  const start = () =>
    createRemote(f.db, f.options, {
      ...f.deps,
      webhook: async (req, receivedAt) => {
        expect(receivedAt).toBeNumber();
        received.resolve(req.url + " " + (await req.text()));
        return new Response(null, { status: 202 });
      },
    });
  let host = start();
  try {
    await host.access({ type: "relay", url: relay.url, key });
    const local = "http://127.0.0.1:20000/hooks/task/" + "a".repeat(43);
    expect(host.webhookUrl(local)).toBeUndefined();
    await host.access({ type: "holdWebhooks", on: true });
    const address = host.webhookUrl(local)!;
    await host.close();
    const post = () => fetch(address + "?id=3", { method: "POST", body: "Build complete" });
    expect((await post()).status).toBe(202);
    host = start();
    expect(await received.promise).toBe(local.replace(":20000", "") + "?id=3 Build complete");
    await host.access({ type: "holdWebhooks", on: false });
    expect(host.webhookUrl(local)).toBeUndefined();
    await host.close();
    expect((await post()).status).toBe(404);
  } finally {
    await host.close();
    await relay.stop();
  }
});

test("relay initialization rejects short keys through the typed channel", async () => {
  const error = await Effect.runPromise(
    Effect.flip(Effect.scoped(Layer.build(RelayServer.layer({ accessKey: "tiny", port: 0 })))),
  );
  expect(error._tag).toBe("RelayError");
});

test("permanent stop fences a rebind already waiting for listener shutdown", async () => {
  using f = fixture();
  const gateway = createGateway({
    ...f.deps,
    outside: undefined,
    bind: f.options.bind,
    store: remoteStore(f.db),
    tailnetName: () => undefined,
  });
  gateway.ensure();
  const reset = gateway.set("lan", true);
  await gateway.stop();
  await reset;
  expect(gateway.running).toBeFalse();
  expect(() => gateway.ensure()).toThrow("stopping");
  await gateway.set("lan", true);
  expect(gateway.port).toBe(0);
  await gateway.stop();
});

test("ending a machine interrupts its pending forward without binding a port", async () => {
  const started = Promise.withResolvers<void>();
  let interrupted = false;
  const layer = PortForwards.layer(() =>
    Effect.callback(() => {
      started.resolve();
      return Effect.sync(() => {
        interrupted = true;
      });
    }),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const forwards = yield* PortForwards;
      const pending = yield* Effect.forkChild(forwards.start("machine", 8080));
      yield* Effect.promise(() => started.promise);
      yield* forwards.end("machine");
      yield* Fiber.await(pending);
      expect(interrupted).toBeTrue();
      expect(forwards.list()).toEqual([]);
    }).pipe(Effect.provide(layer)),
  );
});

test("startup checks the installed build and requests one pairing code through the injected shell", async () => {
  const calls: string[] = [];
  const host = { port: 4000, id: "other", label: "Other", code: "one" };
  const result = await Effect.runPromise(
    startThereEffect(
      async (script) => {
        calls.push(script);
        const stdout = calls.length === 1 ? "w-code:bun 1.4.3\nw-code:ready" : answerLine(host);
        return { code: 0, stdout, stderr: "" };
      },
      {
        version: "test",
        archive: async () => {
          throw Error("unexpected upload");
        },
      },
      { pair: true, problem: String },
    ),
  );
  expect(result).toEqual(host);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toContain("connect --pair");
});

test("interrupting a machine probe cancels the command without starting an upload", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const probe = startThereEffect(
    (_script, options) => {
      started.resolve(options!.signal!);
      return new Promise(() => {});
    },
    {
      version: "test",
      archive: async () => {
        throw Error("unexpected upload");
      },
    },
    { pair: true, problem: String },
  );
  const fiber = Effect.runFork(probe);
  const signal = await started.promise;
  await Effect.runPromise(Fiber.interrupt(fiber));
  expect(signal.aborted).toBeTrue();
});

const other = { id: "other", label: "Other", port: 4000 };
const descriptor = { ...other, protocol: 1, key: "test" };

function directory(db: Database, kind: "ssh" | "direct", request: NonNullable<MachineDeps["request"]>) {
  const secret = memorySecrets("session");
  const stops: number[] = [];
  const host = machineStore(db, {
    own: { id: "local", label: () => "Local" },
    secrets: () => secret,
    runtime: async () => ({
      version: "test",
      archive: async () => {
        throw Error("unexpected upload");
      },
    }),
    run: async (command, args) => ({
      code: command === "ssh" ? 0 : 1,
      stdout: args.at(-1)?.includes(" connect") ? answerLine(other) : "w-code:bun 1.4.3\nw-code:ready",
      stderr: "",
    }),
    hold: () => {
      const index = stops.push(0) - 1;
      const exit = Promise.withResolvers<string>();
      return {
        exited: exit.promise,
        stop() {
          stops[index]++;
          exit.resolve("");
        },
      };
    },
    request,
  });
  db.run("INSERT INTO remoteMachines VALUES(?,?,?,?)", [
    other.id,
    other.label,
    kind,
    kind === "ssh" ? "studio" : "https://unused.invalid",
  ]);
  return { ...host, secret, stops, [Symbol.dispose]: host.close };
}

for (const type of ["disconnect", "forget", "close"] as const) {
  test(type + " cancels the shared SSH attempt and releases its forward once", async () => {
    using f = fixture();
    const reading = Promise.withResolvers<AbortSignal>();
    const late = Promise.withResolvers<typeof descriptor>();
    let first = true;
    using host = directory(f.db, "ssh", async (url, init) => {
      if (first) {
        first = false;
        return Object.assign(new Response(), {
          json() {
            reading.resolve(init.signal!);
            return late.promise;
          },
        });
      }
      return Response.json(url.endsWith("/session") ? {} : descriptor);
    });
    const open = () => host.machines({ type: "open", id: other.id });
    const pending = Promise.allSettled([open(), host.machines({ type: "ssh", target: "studio" })]);
    const signal = await reading.promise;
    expect(signal.aborted).toBeFalse();
    if (type === "close") host.close();
    else await host.machines({ type, id: other.id });
    expect((await pending).map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(signal.aborted).toBeTrue();
    expect(host.stops).toEqual([1]);
    late.resolve(descriptor);
    if (type === "close") return;
    const { machines } = await host.machines({ type: "list" });
    if (type === "forget") {
      expect(machines).toEqual([]);
      expect(await host.secret.get()).toBeNull();
    } else {
      expect(machines).toMatchObject([{ connected: false }]);
      expect((await open()).machines).toMatchObject([{ connected: true }]);
      await host.machines({ type: "disconnect", id: other.id });
    }
    host.close();
    expect(host.stops).toEqual(type === "forget" ? [1] : [1, 1]);
  });
}

// Suspend only after the headers have arrived and the consumer asks for the body.
function stalledBody(status: number) {
  const reading = Promise.withResolvers<AbortSignal>();
  const request = async (_url: unknown, init?: RequestInit) => {
    const read = () => {
      const signal = init!.signal!;
      reading.resolve(signal);
      return new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
    };
    return Object.assign(new Response(null, { status }), { json: read, text: read });
  };
  return { reading: reading.promise, request };
}
for (const status of [200, 400]) {
  test("directory shutdown aborts an in-progress machine response body for HTTP " + status, async () => {
    using f = fixture();
    const stalled = stalledBody(status);
    using host = directory(f.db, "direct", async (url, init) =>
      url.includes("/api/") ? stalled.request(url, init) : Response.json(descriptor),
    );
    const result = Promise.allSettled([host.ask(other.id, "init", [])]);
    const signal = await stalled.reading;
    expect(signal.aborted).toBeFalse();
    host.close();
    expect((await result)[0].status).toBe("rejected");
    expect(signal.aborted).toBeTrue();
  });
  test("interrupting host control aborts the response body for HTTP " + status, async () => {
    using f = fixture();
    writeFileSync(join(f.options.profile, "host.json"), JSON.stringify({ port: 1234, token: "test" }));
    const stalled = stalledBody(status);
    const fiber = Effect.runFork(
      Effect.gen(function* () {
        const call = yield* HostControl;
        yield* call("status");
      }).pipe(Effect.provide(HostControl.layer(f.options.profile, stalled.request))),
    );
    const signal = await stalled.reading;
    expect(signal.aborted).toBeFalse();
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(signal.aborted).toBeTrue();
  });
}
