import type { ServerWebSocket } from "bun";
import type { Machine, Output } from "../run";
import { png } from "./fake-android";
import type { Scene } from "./fake-scrcpy";
import { configUnits, pictureUnit } from "./h264";

const [width, height] = [320, 688];
const sides = ["portrait", "landscape_left", "portrait_upside_down", "landscape_right"];
const letters: Record<number, [string, string]> = {
  0x28: ["\n", "\n"],
  0x2b: ["\t", "\t"],
  0x2c: [" ", " "],
  0x1e: ["1", "!"],
  0x34: ["'", '"'],
  0x37: [".", ">"],
};
for (let i = 0; i < 26; i++) letters[4 + i] = [String.fromCharCode(97 + i), String.fromCharCode(65 + i)];

/** Splits units at their start codes and puts their length in front instead. */
function withLengths(units: Buffer) {
  const startCode = Buffer.from([0, 0, 0, 1]);
  const parts: Buffer[] = [];
  for (let at = 0; at >= 0;) {
    const next = units.indexOf(startCode, at + 4);
    parts.push(units.subarray(at + 4, next < 0 ? undefined : next));
    at = next;
  }
  return parts.map((part) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(part.length);
    return Buffer.concat([size, part]);
  });
}
function envelope(tag: number, payload: Buffer) {
  const head = Buffer.alloc(5);
  head.writeUInt32BE(payload.length + 1);
  head[4] = tag;
  return Buffer.concat([head, payload]);
}

/** Stands in for a Mac with one iPhone simulator, for Xcode's tools and for serve-sim. */
export function fakeMac() {
  const commands: string[] = [];
  /** What reached the simulator, in order. */
  const inputs: string[] = [];
  const mac = {
    commands,
    inputs,
    state: "Shutdown",
    text: "",
    side: "portrait",
    /** Makes the next input fail with this. */
    refuse: "",
    /** How many watch the simulator. */
    films: () => draws.size,
    machine: undefined as unknown as Pick<Machine, "run" | "start" | "forward" | "place">,
    /** Starts serve-sim as someone at the Mac would. */
    serve,
    end,
  };
  let finger: { x: number; y: number } | undefined;
  let clipboard = "";
  let filmed = false;
  const held = new Set<number>();
  const sockets = new Set<ServerWebSocket<undefined>>();
  const draws = new Set<() => void>();
  let server: ReturnType<typeof listen> | undefined;

  /** The raw picture. A turned screen lies on its side in it, with its blue bar still on top. */
  function scene(): Scene {
    const turned = sides.indexOf(mac.side);
    const [w, h] = turned % 2 ? [height, width] : [width, height];
    const box = (x: number, y: number, bw: number, bh: number, rgb: number): Scene["boxes"][number] =>
      [
        [x, y, bw, bh, rgb] as Scene["boxes"][number],
        [y, w - x - bw, bh, bw, rgb] as Scene["boxes"][number],
        [w - x - bw, h - y - bh, bw, bh, rgb] as Scene["boxes"][number],
        [h - y - bh, x, bh, bw, rgb] as Scene["boxes"][number],
      ][turned];
    return {
      width,
      height,
      boxes: [
        [0, 0, width, height, 0xf2f2f7],
        box(0, 0, w, 40, 0x0a60ff),
        box(24, 72, w - 48, 72, 0xffffff),
        box(24, 168, w - 48, 72, 0xffffff),
        ...(finger
          ? [
              [
                Math.round(finger.x * width) - 14,
                Math.round(finger.y * height) - 14,
                28,
                28,
                0xf03030,
              ] as Scene["boxes"][number],
            ]
          : []),
      ],
    };
  }
  function redraw() {
    for (const draw of draws) draw();
  }
  const settings = () =>
    Buffer.concat([
      Buffer.of(0x82),
      Buffer.from(JSON.stringify({ width, height, orientation: mac.side })),
    ]);
  function take(tag: number, message: Record<string, any>) {
    if (tag === 3) {
      inputs.push(`${message.type} ${message.x.toFixed(2)} ${message.y.toFixed(2)}`);
      finger = message.type === "end" ? undefined : { x: message.x, y: message.y };
      redraw();
    } else if (tag === 4) inputs.push("button " + message.button);
    else if (tag === 6 && message.type === "up") held.delete(message.usage);
    else if (tag === 6) {
      held.add(message.usage);
      if (message.usage === 0x2a) mac.text = [...mac.text].slice(0, -1).join("");
      else if (message.usage === 0x19 && held.has(0xe3)) mac.text += clipboard;
      else if (letters[message.usage]) mac.text += letters[message.usage][held.has(0xe1) ? 1 : 0];
      else if (message.usage < 0xe0) inputs.push("key " + message.usage);
    } else if (tag === 7) {
      mac.side = message.orientation;
      redraw();
      for (const socket of sockets) socket.send(settings());
    }
  }
  function film() {
    let index = 0;
    let draw = () => {};
    return new Response(
      new ReadableStream<Uint8Array>({
        start(stream) {
          draw = () => {
            const { boxes } = scene();
            const pixels = new Uint32Array(width * height);
            for (const [left, top, w, h, rgb] of boxes)
              for (let y = Math.max(0, top); y < Math.min(height, top + h); y++)
                pixels.fill(rgb, y * width + Math.max(0, left), y * width + Math.min(width, left + w));
            const [unit] = withLengths(pictureUnit(pixels, width, height, index));
            stream.enqueue(envelope(index++ ? 3 : 2, unit));
          };
          const [sps, pps] = withLengths(configUnits(width, height)).map((unit) => unit.subarray(2));
          const head = Buffer.from([1, ...sps.subarray(3, 6), 0xff, 0xe1]);
          stream.enqueue(envelope(4, Buffer.from("a first picture as JPEG")));
          stream.enqueue(envelope(1, Buffer.concat([head, sps, Buffer.of(1), pps])));
          draws.add(draw);
          draw();
          if (!filmed) {
            filmed = true;
            for (const socket of sockets) socket.send(settings());
          }
        },
        cancel: () => void draws.delete(draw),
      }),
    );
  }
  function listen() {
    return Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      async fetch(request, server) {
        const { pathname, searchParams } = new URL(request.url);
        if (request.headers.has("origin")) return new Response(null, { status: 403 });
        if (pathname === "/sim/helper/A-1/ws" && server.upgrade(request)) return;
        if (pathname === "/sim/helper/A-1/stream.avcc") return film();
        if (pathname === "/sim/pasteboard" && searchParams.get("device") === "A-1") {
          clipboard = ((await request.json()) as { text: string }).text;
          return Response.json({ ok: true });
        }
        return new Response(null, { status: 404 });
      },
      websocket: {
        open(socket: ServerWebSocket<undefined>) {
          sockets.add(socket);
          if (filmed) socket.send(settings());
        },
        close: (socket) => void sockets.delete(socket),
        message(socket, data) {
          const bytes = Buffer.from(data as Buffer);
          const { ack, ...message } = JSON.parse(bytes.subarray(1).toString());
          const error = mac.refuse;
          mac.refuse = "";
          if (!error) take(bytes[0], message);
          if (ack === undefined) return;
          const answer = JSON.stringify({ ack, ok: !error, ...(error && { error }) });
          socket.send(Buffer.concat([Buffer.of(0x84), Buffer.from(answer)]));
        },
      },
    });
  }
  function serve() {
    filmed = false;
    server ??= listen();
  }
  function end() {
    void server?.stop(true);
    server = undefined;
    draws.clear();
    sockets.clear();
  }
  function helper(args: string[]) {
    if (args[0] === "--kill") return end();
    if (args[0] === "--detach") serve();
    const at = `127.0.0.1:${server?.port}/sim/helper/A-1/`;
    return JSON.stringify({
      ...(args[0] === "--list" && { running: !!server }),
      device: "A-1",
      ...(server && {
        url: `http://127.0.0.1:${server.port}/sim`,
        streamUrl: `http://${at}stream.mjpeg`,
        wsUrl: `ws://${at}ws`,
        port: server.port,
      }),
    });
  }
  function simctl(args: string[]) {
    const runtime = "com.apple.CoreSimulator.SimRuntime.";
    switch (args[0]) {
      case "list":
        return JSON.stringify({
          devices: {
            [runtime + "iOS-26-1"]: [{ udid: "A-1", name: "iPhone 17", state: mac.state }],
            [runtime + "tvOS-26-1"]: [{ udid: "T-1", name: "Apple TV", state: "Shutdown" }],
          },
        });
      case "boot":
        mac.state = "Booted";
        return;
      case "shutdown":
        mac.state = "Shutdown";
        return end();
      case "ui":
        return args[2] === "appearance" ? "light" : "large";
      case "io":
        return png(scene());
    }
  }
  mac.machine = {
    async run([program, ...args]): Promise<Output> {
      const name = program.replace(/^.*[\\/]/, "").replace(/\.exe$/, "");
      commands.push([name, ...args].join(" "));
      const known = name === "serve-sim" || name === "xcrun";
      const out = name === "serve-sim" ? helper(args) : known ? simctl(args.slice(1)) : undefined;
      return {
        code: known ? 0 : 1,
        stdout: Buffer.from(out ?? ""),
        stderr: known ? "" : "not found",
      };
    },
    start() {
      throw Error("Nothing goes on running here.");
    },
    forward: async (port) => ({ port, stop() {} }),
    place: async (file) => file,
  };
  return mac;
}
