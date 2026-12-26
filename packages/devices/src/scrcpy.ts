// Speaks to the server of scrcpy, which shows an Android screen as video and takes touches and text.
// It is made for one version of its client, so the file in scrcpy/ and this one change together.
// See NOTICE.md.
import { connect, type Socket } from "node:net";
import { Deferred, Effect, Exit, Scope } from "effect";
import { deviceIO, DeviceStreamError, streamError } from "./session";
import type { TouchPhase } from ".";
import { need, type Machine, type Viewer } from "./run";

export const scrcpyVersion = "5.0.1";
const h264 = 0x68323634;
/** An emulator encodes in software, which is only smooth on a small picture. */
const maxSize = 1280;

/** What Android's virtual keyboard can type, some of it with a dead key. */
const typable =
  /^[\x20-\x7eÀÈÌÒÙàèìòùǸǹẀẁỲỳÁÉÍÓÚÝáéíóúýĆćĹĺŃńŔŕŚśŹźǴǵḈḉḰḱḾḿṔṕẂẃÂÊÎÔÛâêîôûĈĉĜĝĤĥĴĵŜŝŴŵŶŷẐẑÃÑÕãñõĨĩŨũẼẽỸỹÄËÏÖÜäëïöüÿŸḦḧẄẅẌẍẗ]*$/;

const phases = { down: 0, up: 1, move: 2 } satisfies Record<TouchPhase, number>;

/** Reads a socket in pieces of a chosen size. It throws where the socket ends. */
function reader(socket: Socket) {
  const parts = socket[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  let left: Buffer = Buffer.alloc(0);
  return async (length: number) => {
    while (left.length < length) {
      const { done, value } = await parts.next();
      if (done) throw Error("The device ended the connection.");
      left = left.length ? Buffer.concat([left, value]) : value;
    }
    const piece = left.subarray(0, length);
    left = left.subarray(length);
    return piece;
  };
}

/** Starts the server on a device. `adb` is the start of each command, with the device's serial. */
const startScrcpy = Effect.fn("Scrcpy.start")(function* (
  machine: Machine,
  adb: string[],
  server: string,
) {
  const lifetime = yield* Scope.make();
  // Java reads this as a signed number, so the highest bit stays clear.
  const id = (crypto.getRandomValues(new Uint32Array(1))[0] >>> 1).toString(16).padStart(8, "0");
  const file = `/data/local/tmp/w-code-${id}.jar`;
  const viewers = new Map<Viewer, { ready: boolean }>();
  const ended = Promise.withResolvers<void>();
  const sized = yield* Deferred.make<void, DeviceStreamError>();
  let size = { width: 0, height: 0 };
  let video: Socket | undefined;
  let control: Socket | undefined;
  let closed = false;
  let pressed: { x: number; y: number } | undefined;

  const source = yield* deviceIO(() => machine.place(server));
  yield* deviceIO(() => need(machine.run, [...adb, "push", source, file], { timeout: 60000 }));
  // adb's temporary listener can go as soon as both connections are established.
  const target = "localabstract:scrcpy_" + id;
  const forward = Effect.acquireRelease(
    deviceIO(() => need(machine.run, [...adb, "forward", "tcp:0", target])).pipe(
      Effect.map((bytes) => Number(bytes.toString())),
    ),
    (port) =>
      deviceIO(() => machine.run([...adb, "forward", "--remove", "tcp:" + port])).pipe(Effect.ignore),
  );
  function close() {
    Effect.runFork(Scope.close(lifetime, Exit.void));
  }
  function send(packet: Uint8Array) {
    if (!control?.writable) throw Error("The connection to the device ended. Try again.");
    control.write(packet);
  }
  function touch(phase: TouchPhase, x: number, y: number) {
    const { width, height } = size;
    const packet = Buffer.alloc(32);
    packet.set([2, phases[phase]]);
    // The number scrcpy has for a finger that belongs to no real pointer.
    packet.writeBigInt64BE(-2n, 2);
    packet.writeInt32BE(Math.round((x / 1000) * (width - 1)), 10);
    packet.writeInt32BE(Math.round((y / 1000) * (height - 1)), 14);
    packet.writeUInt16BE(width, 18);
    packet.writeUInt16BE(height, 20);
    packet.writeUInt16BE(phase === "up" ? 0 : 0xffff, 22);
    pressed = phase === "up" ? undefined : { x, y };
    if (control?.writable) control.write(packet);
  }
  function key(code: number) {
    for (const action of [phases.down, phases.up]) {
      const packet = Buffer.alloc(14);
      packet.writeUInt8(action, 1);
      packet.writeInt32BE(code, 2);
      send(packet);
    }
  }
  const session = {
    ended: ended.promise,
    close,
    key,
    touch(phase: TouchPhase, x: number, y: number) {
      if (closed) throw Error("The connection to the device ended. Try again.");
      touch(phase, x, y);
    },
    async text(text: string) {
      if (text.split("\n").every((line) => typable.test(line))) {
        for (const [i, line] of text.split("\n").entries()) {
          if (i) key(66);
          for (let start = 0; start < line.length; start += 100) {
            const bytes = Buffer.from(line.slice(start, start + 100));
            const packet = Buffer.alloc(5 + bytes.length);
            packet.writeUInt8(1);
            packet.writeUInt32BE(bytes.length, 1);
            packet.set(bytes, 5);
            send(packet);
          }
        }
        return;
      }
      const bytes = Buffer.from(text);
      const packet = Buffer.alloc(14 + bytes.length);
      packet.writeUInt8(9);
      packet.writeUInt8(1, 9);
      packet.writeUInt32BE(bytes.length, 10);
      packet.set(bytes, 14);
      send(packet);
      // The app reads the clipboard when it gets to the paste key, so the next paste has to wait.
      await Bun.sleep(100);
    },
    watch(viewer: Viewer) {
      if (closed) throw Error("The connection to the device ended. Try again.");
      // Asks for a picture that needs none before it.
      send(Uint8Array.of(17));
      viewers.set(viewer, { ready: false });
      return () => void viewers.delete(viewer);
    },
  };

  function* play(read: ReturnType<typeof reader>) {
    const codec = (yield* deviceIO(() => read(4))).readUInt32BE();
    if (codec !== h264)
      return yield* new DeviceStreamError({ message: "The device sends no H.264 video." });
    let config: Buffer = Buffer.alloc(0);
    while (true) {
      const head = Buffer.from(yield* deviceIO(() => read(12)));
      const flags = head[0];
      if (flags & 0x80) {
        size = { width: head.readUInt32BE(4), height: head.readUInt32BE(8) };
        yield* Deferred.succeed(sized, undefined);
        continue;
      }
      const length = head.readUInt32BE(8);
      if (length > 32 * 1024 * 1024)
        return yield* new DeviceStreamError({ message: "The device sent a picture that is too large." });
      const data = Buffer.from(yield* deviceIO(() => read(length)));
      if (flags & 0x40) {
        config = data;
        continue;
      }
      const isKey = !!(flags & 0x20);
      const chunk = isKey ? Buffer.concat([config, data]) : data;
      for (const [viewer, state] of viewers) {
        state.ready ||= isKey;
        if (state.ready) viewer.chunk(isKey ? "key" : "delta", chunk);
      }
    }
  }
  const connectDevice = Effect.gen(function* () {
    const devicePort = yield* forward;
    let program: ReturnType<Machine["start"]> | undefined;
    yield* Scope.addFinalizer(
      lifetime,
      Effect.sync(() => {
        // The helper normally deletes its file and exits when its sockets close.
        if (program) {
          const helper = program;
          Effect.runFork(
            deviceIO(() => helper.ended).pipe(
              Effect.timeoutOrElse({ duration: 2000, orElse: () => Effect.sync(helper.stop) }),
              Effect.ignore,
            ),
          );
        }
        for (const viewer of viewers.keys()) viewer.ended();
        viewers.clear();
        ended.resolve();
      }),
    );
    const way = yield* Effect.acquireRelease(
      deviceIO(() => machine.forward(devicePort)),
      (way) => Effect.sync(way.stop),
    ).pipe(Scope.provide(lifetime));
    const helper = (program = yield* Effect.try({
      try: () =>
        machine.start([
          ...adb,
          "shell",
          `CLASSPATH=${file} app_process / com.genymobile.scrcpy.Server ${scrcpyVersion} scid=${id}` +
            ` log_level=warn audio=false max_size=${maxSize} max_fps=60 tunnel_forward=true` +
            ` clipboard_autosync=false send_device_meta=false`,
        ]),
      catch: streamError,
    }));
    yield* Scope.addFinalizer(
      lifetime,
      Effect.sync(() => {
        closed = true;
        Deferred.doneUnsafe(
          sized,
          Effect.fail(new DeviceStreamError({ message: "The device ended the connection." })),
        );
        try {
          if (pressed) touch("up", pressed.x, pressed.y);
        } finally {
          video?.destroy();
          control?.end();
        }
      }),
    );
    const failed = (error: DeviceStreamError) =>
      Deferred.fail(sized, error).pipe(Effect.andThen(Effect.sync(close)));
    const died = deviceIO(() => helper.ended).pipe(
      Effect.flatMap((why) =>
        Effect.fail(
          new DeviceStreamError({
            message: "The video helper ended on the device. " + why,
          }),
        ),
      ),
    );
    // adb accepts a connection before the helper listens and then drops it.
    const handshake = Effect.gen(function* () {
      for (let tries = 0; ; tries++) {
        const socket = (video = yield* Effect.try({
          try: () => connect(way.port, "127.0.0.1"),
          catch: streamError,
        }));
        const read = reader(socket);
        if (yield* Effect.isSuccess(deviceIO(() => read(1)))) return read;
        socket.destroy();
        if (tries === 100)
          return yield* new DeviceStreamError({
            message: "The video helper did not start on the device.",
          });
        yield* Effect.sleep(100);
      }
    });
    const read = yield* Effect.raceFirst(handshake, died);
    control = yield* Effect.try({ try: () => connect(way.port, "127.0.0.1"), catch: streamError });
    control.resume().on("error", close).on("close", close);
    yield* Effect.forkIn(died.pipe(Effect.catch(failed)), lifetime);
    yield* Effect.forkIn(Effect.gen(() => play(read)).pipe(Effect.catch(failed)), lifetime);
    yield* Deferred.await(sized).pipe(
      Effect.timeoutOrElse({
        duration: 15000,
        orElse: () => Effect.fail(new DeviceStreamError({ message: "The device sent no video." })),
      }),
    );
    return session;
  });
  return yield* connectDevice.pipe(
    Effect.onError(() =>
      Scope.close(lifetime, Exit.void).pipe(
        Effect.ensuring(
          deviceIO(() => machine.run([...adb, "shell", "rm", "-f", file])).pipe(Effect.ignore),
        ),
      ),
    ),
  );
}, Effect.scoped);

export const openScrcpy = (...args: Parameters<typeof startScrcpy>) =>
  Effect.runPromise(startScrcpy(...args));
