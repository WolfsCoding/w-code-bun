// Speaks to the server of scrcpy, which shows an Android screen as video and takes touches and text.
// It is made for one version of its client, so the file in scrcpy/ and this one change together.
// See NOTICE.md.
import { connect, type Socket } from "node:net";
import { need, type Machine, type Viewer } from "./run";

export const scrcpyVersion = "5.0.1";
const h264 = 0x68323634;
/** An emulator encodes in software, which is only smooth on a small picture. */
const maxSize = 1280;

/** What Android's virtual keyboard can type, some of it with a dead key. */
const typable =
  /^[\x20-\x7eÀÈÌÒÙàèìòùǸǹẀẁỲỳÁÉÍÓÚÝáéíóúýĆćĹĺŃńŔŕŚśŹźǴǵḈḉḰḱḾḿṔṕẂẃÂÊÎÔÛâêîôûĈĉĜĝĤĥĴĵŜŝŴŵŶŷẐẑÃÑÕãñõĨĩŨũẼẽỸỹÄËÏÖÜäëïöüÿŸḦḧẄẅẌẍẗ]*$/;

const phases = { down: 0, up: 1, move: 2 } as const;
export type TouchPhase = keyof typeof phases;
export type Scrcpy = Awaited<ReturnType<typeof openScrcpy>>;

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
export async function openScrcpy(machine: Machine, adb: string[], server: string) {
  // Java reads this as a signed number, so the highest bit stays clear.
  const id = (crypto.getRandomValues(new Uint32Array(1))[0] >>> 1).toString(16).padStart(8, "0");
  const file = `/data/local/tmp/w-code-${id}.jar`;
  const viewers = new Map<Viewer, { ready: boolean }>();
  const ended = Promise.withResolvers<void>();
  const sized = Promise.withResolvers<void>();
  sized.promise.catch(() => {});
  let size = { width: 0, height: 0 };
  let video: Socket | undefined;
  let control: Socket | undefined;
  let closed = false;
  let pressed: { x: number; y: number } | undefined;

  await need(machine.run, [...adb, "push", await machine.place(server), file], { timeout: 60000 });
  const target = "localabstract:scrcpy_" + id;
  const forwarded = await need(machine.run, [...adb, "forward", "tcp:0", target]);
  const devicePort = Number(forwarded.toString());
  // Connections that are open stay so.
  const forget = () =>
    void machine.run([...adb, "forward", "--remove", "tcp:" + devicePort]).catch(() => {});
  const way = await machine.forward(devicePort).catch((error) => {
    forget();
    throw error;
  });
  const program = machine.start([
    ...adb,
    "shell",
    `CLASSPATH=${file} app_process / com.genymobile.scrcpy.Server ${scrcpyVersion} scid=${id}` +
      ` log_level=warn audio=false max_size=${maxSize} max_fps=60 tunnel_forward=true` +
      ` clipboard_autosync=false send_device_meta=false`,
  ]);

  function close() {
    if (closed) return;
    closed = true;
    if (pressed) touch("up", pressed.x, pressed.y);
    video?.destroy();
    control?.end();
    way.stop();
    // The server deletes its file once the sockets are closed, and ends by itself.
    const late = setTimeout(program.stop, 2000);
    void program.ended.then(() => clearTimeout(late));
    for (const viewer of viewers.keys()) viewer.ended();
    viewers.clear();
    ended.resolve();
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
    /** A finger that goes down, moves in a straight line and goes up after `ms`. */
    async drag(from: { x: number; y: number }, to: { x: number; y: number }, ms: number) {
      session.touch("down", from.x, from.y);
      const steps = Math.max(1, Math.round(ms / 16));
      for (let step = 1; step <= steps; step++) {
        await Bun.sleep(ms / steps);
        const at = (a: number, b: number) => a + ((b - a) * step) / steps;
        session.touch("move", at(from.x, to.x), at(from.y, to.y));
      }
      session.touch("up", to.x, to.y);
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
      viewers.set(viewer, { ready: false });
      // Asks for a picture that needs none before it.
      send(Uint8Array.of(17));
      return () => void viewers.delete(viewer);
    },
  };

  async function play(read: ReturnType<typeof reader>) {
    const codec = (await read(4)).readUInt32BE();
    if (codec !== h264) throw Error("The device sends no H.264 video.");
    let config: Buffer = Buffer.alloc(0);
    while (true) {
      const head = Buffer.from(await read(12));
      const flags = head[0];
      if (flags & 0x80) {
        size = { width: head.readUInt32BE(4), height: head.readUInt32BE(8) };
        sized.resolve();
        continue;
      }
      const length = head.readUInt32BE(8);
      if (length > 32 * 1024 * 1024) throw Error("The device sent a picture that is too large.");
      const data = Buffer.from(await read(length));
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
  const died = program.ended.then((why) => {
    throw Error("The video helper ended on the device. " + why);
  });
  died.catch(close);
  try {
    // adb takes a connection before the server listens and then drops it. The server greets with one byte.
    for (let tries = 0; ; tries++) {
      const socket = connect(way.port, "127.0.0.1");
      const read = reader(socket);
      const up = await Promise.race([
        read(1).then(
          () => true,
          () => false,
        ),
        died,
      ]);
      if (up) {
        video = socket;
        control = connect(way.port, "127.0.0.1");
        control.resume().on("error", close).on("close", close);
        play(read).catch((error) => {
          sized.reject(error);
          close();
        });
        break;
      }
      socket.destroy();
      if (tries === 100) throw Error("The video helper did not start on the device.");
      await Bun.sleep(100);
    }
    const late = Bun.sleep(15000).then(() => {
      throw Error("The device sent no video.");
    });
    await Promise.race([sized.promise, died, late]);
  } catch (error) {
    close();
    void machine.run([...adb, "shell", "rm", "-f", file]).catch(() => {});
    throw error;
  } finally {
    forget();
  }
  return session;
}

/** One server for everyone who uses a device at the same time. It ends with the last of them. */
export function shareScrcpy(open: () => Promise<Scrcpy>) {
  type Shared = { session: Promise<Scrcpy>; users: number };
  let shared: Shared | undefined;
  function drop(one: Shared) {
    if (shared === one) shared = undefined;
  }
  return {
    async use() {
      const mine = (shared ??= { session: open(), users: 0 });
      mine.users++;
      let released = false;
      function release() {
        if (released) return;
        released = true;
        if (--mine.users) return;
        drop(mine);
        void mine.session.then(
          (session) => session.close(),
          () => {},
        );
      }
      try {
        const session = await mine.session;
        void session.ended.then(() => drop(mine));
        return { session, release };
      } catch (error) {
        drop(mine);
        release();
        throw error;
      }
    },
    /** The server that runs or starts, if one does. */
    current: async () => shared?.session.catch(() => undefined),
    close: () => void shared?.session.then((session) => session.close()).catch(() => {}),
  };
}
