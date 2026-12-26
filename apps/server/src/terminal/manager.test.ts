import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { PtyAdapter, TerminalManager, terminalLayer } from "./terminal";

function fake(spawn: PtyAdapter["Service"]["spawn"]) {
  const adapter = Layer.succeed(PtyAdapter, {
    shells: () => [{ name: "Shell", argv: ["fake"] }],
    canonical: (cwd) => cwd,
    spawn,
  });
  return terminalLayer(
    () => ({}),
    "token",
    () => [],
  ).pipe(Layer.provide(adapter));
}
const request = {
  type: "open",
  id: "session",
  thread: "thread",
  profile: "Shell",
  cwd: "here",
  cols: 80,
  rows: 24,
};
function connect(manager: TerminalManager["Service"], device?: string) {
  const closed: [number, string][] = [];
  const output: Uint8Array[] = [];
  const socket = {
    data: { device },
    readyState: 1,
    getBufferedAmount: () => 0,
    sendBinary: (data: Uint8Array) => output.push(data),
    close: (code: number, reason: string) => closed.push([code, reason]),
  } as unknown as Parameters<NonNullable<typeof manager.websocket.message>>[0];
  manager.websocket.open!(socket);
  return {
    closed,
    output,
    send: (frame: string | Buffer<ArrayBuffer>) => manager.websocket.message!(socket, frame),
  };
}

test("terminal frames reject malformed input, invalid sizes and unauthenticated opens before spawn", async () => {
  let spawns = 0;
  await Effect.runPromise(
    Effect.gen(function* () {
      const manager = yield* TerminalManager;
      for (const raw of [
        "{",
        "null",
        Buffer.from("data"),
        JSON.stringify(request),
        ...[{ cols: 1 }, { rows: 1.5 }, { thread: "../" }, { run: "  " }, { token: "wrong" }].map(
          (extra) => JSON.stringify({ ...request, token: "token", ...extra }),
        ),
      ]) {
        const client = connect(manager);
        client.send(raw);
        expect(client.closed).toEqual([[1008, "Terminal request failed"]]);
      }
      const client = connect(manager);
      client.send(JSON.stringify({ ...request, token: "token" }));
      expect(client.closed).toEqual([[1008, "This shell could not start. Check its path in Settings"]]);
      expect(spawns).toBe(1);
      expect(manager.state().sessions).toBeEmpty();
    }).pipe(
      Effect.provide(
        fake(() => {
          spawns++;
          throw Error("secret path");
        }),
      ),
    ),
  );
});

test("paired shells preserve output bytes and survive a rejected input frame until revoked", async () => {
  let output!: (bytes: Uint8Array) => void;
  let kills = 0;
  await Effect.runPromise(
    Effect.gen(function* () {
      const manager = yield* TerminalManager;
      const client = connect(manager, "paired");
      client.send(JSON.stringify(request));
      const binary = Uint8Array.of(0xff, 0x00, 0x01);
      output(binary);
      expect(client.output[0]).toBe(binary);
      client.send(JSON.stringify({ type: "input", data: 2 }));
      expect(client.closed).toEqual([[1008, "Terminal request failed"]]);
      expect(manager.folders()).toEqual(["here"]);
      manager.closeDevice("other");
      expect(kills).toBe(0);
      manager.closeDevice("paired");
    }).pipe(
      Effect.provide(
        fake((_, options) => {
          output = (data) => options.terminal.data({} as Bun.Terminal, data);
          return {
            pid: 1,
            terminal: undefined,
            exited: new Promise(() => {}),
            kill: () => {
              kills++;
            },
          };
        }),
      ),
    ),
  );
  expect(kills).toBe(1);
});

test("a natural exit keeps the screen and replacement ignores output from the old process", async () => {
  const processes: { exit: (code: number) => void; print: (bytes: Uint8Array) => void }[] = [];
  const killed: number[] = [];
  const layer = fake((_, options) => {
    const exit = Promise.withResolvers<number>();
    const pid = processes.push({
      exit: exit.resolve,
      print: (bytes) => options.terminal.data({} as Bun.Terminal, bytes),
    });
    return {
      pid,
      exited: exit.promise,
      terminal: undefined,
      kill: () => {
        killed.push(pid);
      },
    };
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      const manager = yield* TerminalManager;
      const first = connect(manager, "paired");
      first.send(JSON.stringify(request));
      processes[0].exit(7);
      yield* Effect.yieldNow;
      expect(first.closed).toEqual([[1000, "7"]]);
      expect(manager.folders()).toBeEmpty();
      expect(manager.state().sessions.map(({ id }) => id)).toEqual(["session"]);
      const next = connect(manager, "paired");
      next.send(JSON.stringify(request));
      processes[0].print(Uint8Array.of(1));
      processes[1].print(Uint8Array.of(2));
      expect(next.output).toEqual([Uint8Array.of(2)]);
    }).pipe(Effect.provide(layer)),
  );
  expect(killed).toEqual([2]);
});
