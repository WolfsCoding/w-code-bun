import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { createDevices } from "@w-code/devices/host";
import { createGateway } from "@w-code/remote/gateway";
import { remoteStore } from "@w-code/remote/store";
import { Context, Effect, Exit, Fiber, Layer, Scope } from "effect";
import { taskScope } from "../tasks/runtime";
import { PtyAdapter, TerminalManager, terminalLayer } from "../terminal/terminal";

test("a network change cannot reopen a gateway during shutdown", async () => {
  using db = new Database(":memory:");
  const stopping = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  // Hold the first listener's stop until both the change and shutdown have started.
  const listen = spyOn(Bun, "serve").mockImplementation(
    () =>
      ({
        port: 4780,
        stop() {
          stopping.resolve();
          return release.promise;
        },
      }) as Bun.Server<unknown>,
  );
  try {
    const gateway = createGateway({
      store: remoteStore(db),
      bind: { lan: "127.0.0.1", port: 0 },
      tailnetName: () => undefined,
      ownPorts: () => [],
      asset: async () => new Response(),
      call: async () => new Response(),
      left() {},
      upgrade: () => false,
      websocket: { message() {} },
    });
    try {
      gateway.ensure();
      const change = gateway.set("lan", true);
      await Promise.race([
        stopping.promise,
        change.then(() => {
          throw Error("The gateway skipped stopping the first listener");
        }),
      ]);
      const closing = gateway.stop();
      release.resolve();
      // Cancellation of a pending change is allowed, but shutdown itself must succeed.
      await Promise.all([closing, change.catch(() => {})]);
      expect(listen).toHaveBeenCalledTimes(1);
      expect(gateway.running).toBeFalse();
      expect(gateway.port).toBe(0);
    } finally {
      release.resolve();
      await gateway.stop();
    }
  } finally {
    listen.mockRestore();
  }
});

test("scheduler shutdown waits for the last worker's asynchronous cleanup", async () => {
  const jobs = taskScope();
  const cleaning = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const order: string[] = [];
  const worker = jobs.fork(
    Effect.never.pipe(
      Effect.ensuring(
        Effect.promise(async () => {
          cleaning.resolve();
          await release.promise;
          order.push("cleaned");
        }),
      ),
    ),
  );
  const close = Promise.resolve(jobs.close()).then(() => order.push("closed"));
  try {
    await cleaning.promise;
  } finally {
    release.resolve();
    await Promise.all([close, Effect.runPromise(Fiber.await(worker))]);
  }
  expect(order).toEqual(["cleaned", "closed"]);
});

test("a failed shell kill does not prevent the remaining terminals from closing", async () => {
  const scope = Scope.makeUnsafe();
  const killed: number[] = [];
  let next = 0;
  const adapter = Layer.succeed(PtyAdapter, {
    shells: () => [{ name: "Shell", argv: ["fake"] }],
    canonical: (cwd) => cwd,
    spawn() {
      const pid = ++next;
      return {
        pid,
        terminal: undefined,
        exited: new Promise<number>(() => {}),
        kill() {
          killed.push(pid);
          if (pid === 1) throw Error("Shell already gone");
        },
      };
    },
  });
  const layer = terminalLayer(
    () => ({}),
    "token",
    () => [],
  ).pipe(Layer.provide(adapter));
  const manager = Context.get(Effect.runSync(Layer.buildWithScope(layer, scope)), TerminalManager);
  try {
    for (const id of ["one", "two"]) {
      Effect.runSync(
        manager.start({
          type: "open",
          id,
          thread: "thread",
          profile: "Shell",
          token: "token",
          cwd: "root",
          cols: 80,
          rows: 24,
        }),
      );
    }
    // Reporting a failed kill to the caller is allowed once every session is cleaned up.
    await Effect.runPromiseExit(Scope.close(scope, Exit.void));
    expect(killed.toSorted()).toEqual([1, 2]);
    expect(manager.state().sessions).toEqual([]);
  } finally {
    await Effect.runPromiseExit(Scope.close(scope, Exit.void));
    manager.close();
  }
});

test("a simulator that finishes starting during shutdown is stopped exactly once", async () => {
  const booting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const commands: string[][] = [];
  const devices = createDevices({
    log: "unused",
    machine: {
      probe: async () => ({ platform: "darwin", tools: {} }),
      async run(command) {
        commands.push(command);
        if (command[2] === "boot") {
          booting.resolve();
          await release.promise;
        }
        const devices = { "runtime.iOS-18-1": [{ udid: "test", name: "Phone", state: "Shutdown" }] };
        return { code: 0, stdout: Buffer.from(JSON.stringify({ devices })), stderr: "" };
      },
    },
  });
  devices.configure({ devices: true, agentDevices: false });
  const open = devices.openDevice("thread", "ios:test");
  try {
    await Promise.race([
      booting.promise,
      open.then(() => {
        throw Error("The simulator never started booting");
      }),
    ]);
    const closing = devices.close();
    release.resolve();
    await Promise.all([closing, open.catch(() => {})]);
    expect(commands.filter((command) => command[2] === "shutdown")).toEqual([
      ["xcrun", "simctl", "shutdown", "test"],
    ]);
  } finally {
    release.resolve();
    await Promise.all([devices.close(), open.catch(() => {})]);
  }
});
