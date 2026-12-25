import type { Socket } from "bun";
import type { Started } from "../run";
import { configUnits, pictureUnit } from "./h264";

export type Scene = {
  width: number;
  height: number;
  boxes: [x: number, y: number, w: number, h: number, rgb: number][];
};
export type FakeInput = {
  touch: (phase: string, x: number, y: number) => void;
  key: (code: number) => void;
  text: (text: string, pasted: boolean) => void;
};

/** Stands in for the server of scrcpy: video on the first connection, control on the second. */
export function serveScrcpy(port: number, scene: () => Scene, input: FakeInput): Started {
  const ended = Promise.withResolvers<string>();
  let video: Socket<undefined> | undefined;
  let control: Socket<undefined> | undefined;
  let queued: Buffer = Buffer.alloc(0);
  let commands: Buffer = Buffer.alloc(0);
  let size = { width: 0, height: 0 };
  let drawn = "";
  let index = 0;

  function flush() {
    if (video && queued.length) queued = queued.subarray(Math.max(0, video.write(queued)));
  }
  function send(...parts: Uint8Array[]) {
    queued = Buffer.concat([queued, ...parts]);
    flush();
  }
  function packet(flags: number, data: Uint8Array) {
    const head = Buffer.alloc(12);
    head.writeBigUInt64BE(BigInt(Date.now()) * 1000n);
    head[0] = flags;
    head.writeUInt32BE(data.length, 8);
    send(head, data);
  }
  function draw(anew: boolean) {
    const now = scene();
    const next = JSON.stringify(now);
    if (!video || (!anew && next === drawn)) return;
    drawn = next;
    const width = Math.round(now.width / 16) * 16;
    const height = Math.round(now.height / 16) * 16;
    if (anew || size.width !== width || size.height !== height) {
      size = { width, height };
      index = 0;
      const session = Buffer.alloc(12);
      session[0] = 0x80;
      session.writeUInt32BE(width, 4);
      session.writeUInt32BE(height, 8);
      send(session);
      packet(0x40, configUnits(width, height));
    }
    const pixels = new Uint32Array(width * height);
    for (const [left, top, w, h, rgb] of now.boxes)
      for (let y = Math.max(0, top); y < Math.min(height, top + h); y++)
        pixels.fill(rgb, y * width + Math.max(0, left), y * width + Math.min(width, left + w));
    packet(index ? 0 : 0x20, pictureUnit(pixels, width, height, index));
    index++;
  }
  /** Takes one command off the front, once all of it is there. */
  function next() {
    const need = (length: number) => commands.length >= length;
    if (!need(1)) return false;
    let length = 1;
    switch (commands[0]) {
      case 0:
        if (!need((length = 14))) return false;
        if (commands[1] === 0) input.key(commands.readInt32BE(2));
        break;
      case 1: {
        if (!need(5) || !need((length = 5 + commands.readUInt32BE(1)))) return false;
        // The keyboard has letters with one accent at most and drops the rest.
        const letters = [...commands.subarray(5, length).toString()];
        input.text(
          letters.filter((one) => one < "\x7f" || one.normalize("NFD").length === 2).join(""),
          false,
        );
        break;
      }
      case 2: {
        if (!need((length = 32))) return false;
        const [x, y] = [commands.readInt32BE(10), commands.readInt32BE(14)];
        // The server ignores what was meant for a picture of another size.
        if (commands.readUInt16BE(18) === size.width && commands.readUInt16BE(20) === size.height)
          input.touch(["down", "up", "move"][commands[1]], x, y);
        break;
      }
      case 9:
        if (!need(14) || !need((length = 14 + commands.readUInt32BE(10)))) return false;
        input.text(commands.subarray(14, length).toString(), commands[9] === 1);
        break;
      case 17:
        draw(true);
        break;
      default:
        throw Error("Unknown command " + commands[0]);
    }
    commands = commands.subarray(length);
    return true;
  }
  const server = Bun.listen<undefined>({
    hostname: "127.0.0.1",
    port,
    socket: {
      open(socket) {
        if (video) return void (control = socket);
        video = socket;
        send(Buffer.from([0]), Buffer.from("h264"));
        draw(true);
      },
      data(socket, data) {
        if (socket !== control) return;
        commands = Buffer.concat([commands, data]);
        while (next());
      },
      drain: flush,
      close: () => stop(""),
      error: () => stop(""),
    },
  });
  const timer = setInterval(() => draw(false), 25);
  function stop(why: string) {
    clearInterval(timer);
    server.stop(true);
    ended.resolve(why);
  }
  return { ended: ended.promise, stop: () => stop("") };
}
