import { expect, test } from "bun:test";
import { Effect, Exit, Scope } from "effect";
import { videoChunks } from ".";
import type { Driver, Machine, Viewer } from "./run";
import { openScrcpy } from "./scrcpy";
import { shareSession } from "./session";
import { DeviceStreams, deviceStreamsLayer, makeDeviceStreams } from "./streams";

const driver = (watch: Driver["watch"]): Driver => ({
  watch,
  screenshot: async () => Buffer.alloc(0),
  detail: async () => ({}),
  tree: async () => "",
  act: async () => {},
  stop: async () => {},
});

test("video preserves offsets, length and kind, and releases a subscription even when it ends before watch resolves", async () => {
  let left = 0;
  const layer = deviceStreamsLayer((id) => {
    expect(id).toBe("ios:a@somebody@mac");
    return driver(async (viewer) => {
      viewer.chunk("key", Uint8Array.of(99, 3, 5, 7, 99).subarray(1, 4));
      viewer.ended();
      viewer.chunk("delta", Uint8Array.of(1));
      return () => {
        left++;
      };
    });
  });
  const body = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* (yield* DeviceStreams).video("ios:a@somebody@mac");
    }).pipe(Effect.provide(layer)),
  );
  const reader = body.getReader();
  expect((await reader.read()).value).toEqual(Uint8Array.of(0, 0, 0, 3, videoChunks.key, 3, 5, 7));
  expect((await reader.read()).done).toBeTrue();
  expect(left).toBe(1);
});

test("host shutdown closes an active response and later callbacks do not release it twice", async () => {
  let feed!: Viewer;
  let left = 0;
  const scope = Scope.makeUnsafe();
  const streams = makeDeviceStreams(scope, () =>
    driver(async (viewer) => {
      feed = viewer;
      return () => {
        left++;
      };
    }),
  );
  const body = await Effect.runPromise(streams.video("phone:1"));
  const reader = body.getReader();
  await Effect.runPromise(Scope.close(scope, Exit.void));
  feed.ended();
  feed.chunk("turns", Uint8Array.of(2));
  expect((await reader.read()).done).toBeTrue();
  expect(left).toBe(1);
});

test("the owner joins a late subscription and prevents new acquisitions", async () => {
  const owner = Scope.makeUnsafe();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const events: string[] = [];
  const streams = makeDeviceStreams(owner, () => {
    events.push("lookup");
    return driver(async () => {
      started.resolve();
      await release.promise;
      return () => events.push("leave");
    });
  });
  const pending = Effect.runPromiseExit(streams.video("phone:1"));
  await started.promise;
  const closing = Effect.runPromise(Scope.close(owner, Exit.void)).then(() => events.push("closed"));
  release.resolve();
  await Promise.all([closing, pending]);
  const late = await Effect.runPromiseExit(streams.act("phone:1", { type: "key", key: "home" }));
  expect(Exit.isFailure(late)).toBeTrue();
  expect(events).toEqual(["lookup", "leave", "closed"]);
});

test("a failed subscription releases its shared connection and the next watch can retry", async () => {
  const events: string[] = [];
  const shared = shareSession(async () => {
    const first = !events.length;
    events.push("open");
    return {
      ended: new Promise<void>(() => {}),
      close: () => {
        events.push("close");
      },
      watch() {
        if (first) throw Error("cannot subscribe");
        return () => {
          events.push("leave");
        };
      },
    };
  });
  const viewer = { chunk() {}, ended() {} };
  await expect(shared.watch(viewer)).rejects.toThrow("cannot subscribe");
  const [a, b] = await Promise.all([shared.watch(viewer), shared.watch(viewer)]);
  a();
  a();
  b();
  await shared.close();
  expect(events).toEqual(["open", "close", "open", "leave", "leave", "close"]);
});

test("failed scrcpy launch releases the forwarded port and removes the pushed helper", async () => {
  const events: string[] = [];
  const machine = {
    place: async (path: string) => path,
    run: async (args: string[]) => {
      events.push(args.slice(1, 3).join(" "));
      return { code: 0, stdout: Buffer.from("123"), stderr: "" };
    },
    forward: async (port: number) => ({ port, stop: () => events.push("stop") }),
    start: () => {
      throw Error("cannot launch");
    },
  } as unknown as Machine;
  await expect(openScrcpy(machine, ["adb"], "helper")).rejects.toThrow("cannot launch");
  expect(events).toEqual(["push helper", "forward tcp:0", "stop", "shell rm", "forward --remove"]);
});
