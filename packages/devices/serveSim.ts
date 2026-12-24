// Speaks to serve-sim, which films an iOS simulator and takes touches and keys for it. The messages
// and the turning of a wide screen follow T3 Code's stream.ts. See NOTICE.md.
import type { DeviceKey, Orientation, TouchPhase } from ".";
import { need, type Machine, type Viewer } from "./run";

const tags = { touch: 3, button: 4, key: 6, orientation: 7, screen: 0x82, answer: 0x84 };
const parts = { settings: 1, key: 2, delta: 3 };
const phases: Record<TouchPhase, string> = { down: "begin", move: "move", up: "end" };
const sides: Record<Orientation, string> = {
  portrait: "portrait",
  landscape: "landscape_left",
  portraitUpsideDown: "portrait_upside_down",
  landscapeRight: "landscape_right",
};
/** The keys of a USB keyboard. */
const keyboard: Partial<Record<DeviceKey, number>> = {
  enter: 0x28,
  back: 0x29,
  delete: 0x2a,
  right: 0x4f,
  left: 0x50,
  down: 0x51,
  up: 0x52,
};
const shift = 0xe1;
const command = 0xe3;
/** What a US keyboard writes, first alone and then with Shift. */
const letters = new Map<string, { usage: number; shifted: boolean }>();
for (const [first, plain, shifted] of [
  [0x04, "abcdefghijklmnopqrstuvwxyz", "ABCDEFGHIJKLMNOPQRSTUVWXYZ"],
  [0x1e, "1234567890\n", "!@#$%^&*()"],
  [0x2b, "\t -=[]\\", "  _+{}|"],
  [0x33, ";'`,./", ':"~<>?'],
] as const) {
  [...shifted].forEach((letter, i) => letters.set(letter, { usage: first + i, shifted: true }));
  [...plain].forEach((letter, i) => letters.set(letter, { usage: first + i, shifted: false }));
}

const startCode = Buffer.from([0, 0, 0, 1]);
/** Turns video whose units begin with their length into one whose units begin with a start code. */
function withStartCodes(video: Buffer, lengthSize: number) {
  const units: Buffer[] = [];
  for (let at = 0; at + lengthSize <= video.length;) {
    const end = at + lengthSize + video.readUIntBE(at, lengthSize);
    units.push(startCode, video.subarray(at + lengthSize, end));
    at = end;
  }
  return Buffer.concat(units);
}
/** Reads the settings a decoder needs from an `avcC` box. */
export function readSettings(box: Buffer) {
  const units: Buffer[] = [];
  let at = 5;
  for (const mask of [31, 255])
    for (let count = box[at++] & mask; count > 0; count--) {
      const end = at + 2 + box.readUInt16BE(at);
      units.push(startCode, box.subarray(at + 2, end));
      at = end;
    }
  return { lengthSize: (box[4] & 3) + 1, units: Buffer.concat(units) };
}

type Screen = { width: number; height: number; orientation: string };
/** The pictures stay as the display is built, so a turned one needs these quarter turns. */
function turnsOf({ width, height, orientation }: Screen) {
  if (width > height) return 0;
  const turned = ["portrait", "landscape_left", "portrait_upside_down", "landscape_right"];
  return Math.max(0, turned.indexOf(orientation));
}

/** serve-sim for one simulator. It starts with the first use and stays until `close`. */
export function serveSim(machine: Machine, program: string, udid: string) {
  /** Whether W Code started it. One that ran before belongs to someone else and stays. */
  let ours = false;
  const ask = async (args: string[]) => {
    const said = (await need(machine.run, [program, ...args, udid], { timeout: 60000 })).toString();
    return JSON.parse(said.slice(said.indexOf("{"))) as {
      running?: boolean;
      port?: number;
      streamUrl?: string;
    };
  };
  /** It ends by itself with the simulator, so each connection asks where it is now. */
  async function find() {
    let found = await ask(["--list", "-q"]);
    if (!found.running) {
      ours = true;
      found = await ask(["--detach", "-q"]);
    }
    if (!found.port || !found.streamUrl)
      throw Error("serve-sim gave an unknown answer. Update it: npm install -g serve-sim");
    return { port: found.port, path: new URL(found.streamUrl).pathname.split("/helper/")[0] };
  }

  async function open() {
    const { port, path } = await find();
    const way = await machine.forward(port);
    const at = `127.0.0.1:${way.port}${path}`;
    const film = (signal: AbortSignal) => fetch(`http://${at}/helper/${udid}/stream.avcc`, { signal });
    const ended = Promise.withResolvers<void>();
    const sized = Promise.withResolvers<void>();
    const viewers = new Map<Viewer, () => void>();
    const answers = new Map<number, (answer: { ok: boolean; error?: string }) => void>();
    let screen: Screen = { width: 0, height: 0, orientation: "portrait" };
    let count = 0;
    let closed = false;
    let pressed: { x: number; y: number } | undefined;

    // It knows the screen and takes input only once it has filmed.
    const first = new AbortController();
    try {
      const filming = await film(first.signal);
      if (!filming.ok) throw Error("serve-sim cannot film this simulator.");
      await filming.body!.getReader().read();
    } catch (error) {
      first.abort();
      way.stop();
      throw error;
    }
    const socket = new WebSocket(`ws://${at}/helper/${udid}/ws`);
    socket.binaryType = "arraybuffer";
    socket.onmessage = ({ data }) => {
      if (!(data instanceof ArrayBuffer)) return;
      const [tag] = new Uint8Array(data);
      if (tag !== tags.screen && tag !== tags.answer) return;
      const message = JSON.parse(Buffer.from(data, 1).toString());
      if (tag === tags.answer) return answers.get(message.ack)?.(message);
      screen = message;
      sized.resolve();
      for (const viewer of viewers.keys()) turn(viewer);
    };
    socket.onclose = close;

    function turn(viewer: Viewer) {
      viewer.chunk("turns", Uint8Array.of(turnsOf(screen)));
    }
    function close() {
      if (closed) return;
      if (pressed && socket.readyState === WebSocket.OPEN) send("touch", { type: "end", ...pressed });
      closed = true;
      socket.close();
      way.stop();
      for (const [viewer, leave] of viewers) {
        leave();
        viewer.ended();
      }
      viewers.clear();
      for (const answer of answers.values()) answer({ ok: false });
      sized.reject(Error("serve-sim ended the connection."));
      ended.resolve();
    }
    function send(tag: "touch" | "button" | "key" | "orientation", message: object) {
      if (closed) throw Error("The connection to the simulator ended. Try again.");
      socket.send(Buffer.concat([Buffer.of(tags[tag]), Buffer.from(JSON.stringify(message))]));
    }
    /** It handles what arrives together at the same time, so each waits for the one before. */
    async function deliver(tag: "touch" | "button" | "key", message: object) {
      const ack = ++count;
      const answer = Promise.withResolvers<{ ok: boolean; error?: string }>();
      answers.set(ack, answer.resolve);
      const late = setTimeout(() => answer.resolve({ ok: false, error: "It did not answer." }), 5000);
      try {
        send(tag, { ...message, ack });
        const { ok, error } = await answer.promise;
        if (!ok) throw Error("The simulator did not take the input. " + (error ?? ""));
      } finally {
        clearTimeout(late);
        answers.delete(ack);
      }
    }
    async function press(usage: number, held?: number) {
      if (held) await deliver("key", { type: "down", usage: held });
      await deliver("key", { type: "down", usage });
      await deliver("key", { type: "up", usage });
      if (held) await deliver("key", { type: "up", usage: held });
    }

    const late = setTimeout(close, 15000);
    try {
      await sized.promise;
    } finally {
      clearTimeout(late);
      first.abort();
    }
    return {
      ended: ended.promise,
      close,
      async touch(phase: TouchPhase, x: number, y: number) {
        const [across, down] = [x / 1000, y / 1000];
        const [px, py] = [
          [across, down],
          [down, 1 - across],
          [1 - across, 1 - down],
          [1 - down, across],
        ][turnsOf(screen)];
        pressed = phase === "up" ? undefined : { x: px, y: py };
        await deliver("touch", { type: phases[phase], x: px, y: py });
      },
      async key(key: DeviceKey) {
        if (key === "home") return deliver("button", { button: "home" });
        const usage = keyboard[key];
        if (!usage) throw Error("A simulator has no such key.");
        await press(usage);
      },
      async text(text: string) {
        const typed = [...text].map((letter) => letters.get(letter));
        if (typed.every((key) => key !== undefined)) {
          for (const { usage, shifted } of typed) await press(usage, shifted ? shift : undefined);
          return;
        }
        const sent = await fetch(`http://${at}/pasteboard?device=${udid}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        });
        if (!sent.ok) throw Error("The simulator did not take the text.");
        await press(letters.get("v")!.usage, command);
        // The app reads the clipboard when it gets to the keys, so the next paste has to wait.
        await Bun.sleep(100);
      },
      rotate: (to: Orientation) => send("orientation", { orientation: sides[to] }),
      watch(viewer: Viewer) {
        if (closed) throw Error("The connection to the simulator ended. Try again.");
        const stop = new AbortController();
        const leave = () => {
          viewers.delete(viewer);
          stop.abort();
        };
        viewers.set(viewer, leave);
        turn(viewer);
        void play(viewer, film(stop.signal))
          .catch(() => {})
          .then(() => {
            if (viewers.delete(viewer)) viewer.ended();
          });
        return leave;
      },
    };
  }
  async function play(viewer: Viewer, film: Promise<Response>) {
    let left: Buffer = Buffer.alloc(0);
    let settings: ReturnType<typeof readSettings> | undefined;
    for await (const piece of (await film).body!) {
      left = Buffer.concat([left, piece]);
      while (left.length >= 5) {
        const end = 4 + left.readUInt32BE();
        if (left.length < end) break;
        const data = left.subarray(5, end);
        if (left[4] === parts.settings) settings = readSettings(data);
        else if (settings && (left[4] === parts.key || left[4] === parts.delta)) {
          const video = withStartCodes(data, settings.lengthSize);
          if (left[4] === parts.key) viewer.chunk("key", Buffer.concat([settings.units, video]));
          else viewer.chunk("delta", video);
        }
        left = left.subarray(end);
      }
    }
  }
  return {
    open,
    close: () => (ours ? machine.run([program, "--kill", udid], { leaving: true }) : undefined),
  };
}
