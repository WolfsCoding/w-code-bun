// Speaks to serve-sim, which films an iOS simulator and takes touches and keys for it. The messages
// and the turning of a wide screen follow T3 Code's stream.ts. See NOTICE.md.
import { Effect, Exit, Fiber, Scope } from "effect";
import { deviceIO, DeviceStreamError, inDeviceScope, streamError } from "./session";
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
  const owner = Scope.makeUnsafe();
  let closing: Promise<void> | undefined;
  /** Whether W Code started it. One that ran before belongs to someone else and stays. */
  let ours = false;
  // The owner closes in reverse order, after the last in-flight connection has settled.
  Effect.runSync(
    Scope.addFinalizer(
      owner,
      Effect.suspend(() =>
        ours
          ? deviceIO(() => machine.run([program, "--kill", udid], { leaving: true })).pipe(Effect.ignore)
          : Effect.void,
      ),
    ),
  );
  const ask = async (command: "--list" | "--detach") => {
    const said = (
      await need(machine.run, [program, command, "-q", udid], { timeout: 60000 })
    ).toString();
    if (command === "--detach") ours = true;
    return JSON.parse(said.slice(said.indexOf("{"))) as {
      running?: boolean;
      port?: number;
      streamUrl?: string;
    };
  };
  const connect = Effect.fn("ServeSim.connect")(function* (scope: Scope.Closeable) {
    // Let an issued command finish, with an interruption point before starting the helper.
    let found = yield* deviceIO(() => ask("--list")).pipe(Effect.uninterruptible);
    if (!found.running) found = yield* deviceIO(() => ask("--detach")).pipe(Effect.uninterruptible);
    if (!found.port || !found.streamUrl)
      return yield* new DeviceStreamError({
        message: "serve-sim gave an unknown answer. Update it: npm install -g serve-sim",
      });
    const { port, streamUrl } = found;
    const path = yield* Effect.try({
      try: () => new URL(streamUrl).pathname.split("/helper/")[0],
      catch: streamError,
    });
    const ended = Promise.withResolvers<void>();
    const sized = Promise.withResolvers<void>();
    const viewers = new Map<Viewer, () => void>();
    const answers = new Map<number, (answer: { ok: boolean; error?: string }) => void>();
    let screen: Screen = { width: 0, height: 0, orientation: "portrait" };
    let count = 0;
    let closed = false;
    let pressed: { x: number; y: number } | undefined;

    sized.promise.catch(() => {});
    const playbackScope = yield* Scope.fork(scope);
    // Close the socket and forwarding before notifying viewers and pending inputs.
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        for (const [viewer, leave] of viewers) {
          leave();
          viewer.ended();
        }
        viewers.clear();
        for (const answer of answers.values()) answer({ ok: false });
        sized.reject(Error("serve-sim ended the connection."));
        ended.resolve();
      }),
    );
    const way = yield* Effect.acquireRelease(
      deviceIO(() => machine.forward(port)),
      (way) => Effect.sync(way.stop),
    ).pipe(Scope.provide(scope));
    const at = `127.0.0.1:${way.port}${path}`;
    const film = (signal: AbortSignal) => fetch(`http://${at}/helper/${udid}/stream.avcc`, { signal });
    // It knows the screen and takes input only once it has filmed.
    const first = yield* Effect.acquireRelease(
      Effect.sync(() => new AbortController()),
      (first) => Effect.sync(() => first.abort()),
    );
    const filming = yield* deviceIO(() => film(first.signal));
    if (!filming.ok || !filming.body)
      return yield* new DeviceStreamError({ message: "serve-sim cannot film this simulator." });
    yield* deviceIO(() => filming.body!.getReader().read());
    const socket = yield* Effect.try({
      try: () => new WebSocket(`ws://${at}/helper/${udid}/ws`),
      catch: streamError,
    });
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
      Effect.runFork(Scope.close(scope, Exit.void));
    }
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        try {
          if (pressed && socket.readyState === WebSocket.OPEN)
            send("touch", { type: "end", ...pressed });
        } finally {
          closed = true;
          socket.close();
        }
      }),
    );
    function send(tag: "touch" | "button" | "key" | "orientation", message: object) {
      if (closed) throw Error("The connection to the simulator ended. Try again.");
      socket.send(Buffer.concat([Buffer.of(tags[tag]), Buffer.from(JSON.stringify(message))]));
    }
    /** It handles what arrives together at the same time, so each waits for the one before. */
    async function deliver(tag: "touch" | "button" | "key", message: object) {
      const ack = ++count;
      const answer = Promise.withResolvers<{ ok: boolean; error?: string }>();
      answers.set(ack, answer.resolve);
      try {
        send(tag, { ...message, ack });
        const { ok, error } = await Effect.runPromise(
          Effect.promise(() => answer.promise).pipe(
            Effect.timeoutOrElse({
              duration: 5000,
              orElse: () => Effect.succeed({ ok: false, error: "It did not answer." }),
            }),
          ),
        );
        if (!ok) throw Error("The simulator did not take the input. " + (error ?? ""));
      } finally {
        answers.delete(ack);
      }
    }
    async function press(usage: number, held?: number) {
      if (held) await deliver("key", { type: "down", usage: held });
      await deliver("key", { type: "down", usage });
      await deliver("key", { type: "up", usage });
      if (held) await deliver("key", { type: "up", usage: held });
    }

    yield* deviceIO(() => sized.promise).pipe(
      Effect.timeoutOrElse({
        duration: 15000,
        orElse: () => Effect.fail(new DeviceStreamError({ message: "serve-sim ended the connection." })),
      }),
    );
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
        // Each viewer has its own HTTP response and can leave independently.
        const playback = Effect.runSync(
          Effect.forkIn(
            play(viewer, film).pipe(
              Effect.ignore,
              Effect.ensuring(
                Effect.sync(() => {
                  if (viewers.delete(viewer)) viewer.ended();
                }),
              ),
            ),
            playbackScope,
          ),
        );
        const leave = () => {
          viewers.delete(viewer);
          Effect.runFork(Fiber.interrupt(playback));
        };
        viewers.set(viewer, leave);
        turn(viewer);
        return leave;
      },
    };
  }, Effect.scoped);
  function open() {
    const scope = Scope.forkUnsafe(owner);
    return Effect.runPromise(
      connect(scope).pipe(
        Effect.onError(() => Scope.close(scope, Exit.void)),
        inDeviceScope(owner),
      ),
    );
  }
  const play = Effect.fn("ServeSim.play")(function* (
    viewer: Viewer,
    film: (signal: AbortSignal) => Promise<Response>,
  ) {
    const stop = yield* Effect.acquireRelease(
      Effect.sync(() => new AbortController()),
      (stop) => Effect.sync(() => stop.abort()),
    );
    const response = yield* deviceIO(() => film(stop.signal));
    if (!response.ok || !response.body)
      return yield* new DeviceStreamError({ message: "serve-sim cannot film this simulator." });
    const reader = response.body.getReader();
    let left: Buffer = Buffer.alloc(0);
    let settings: ReturnType<typeof readSettings> | undefined;
    while (true) {
      const { done, value: piece } = yield* deviceIO(() => reader.read());
      if (done) return;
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
  }, Effect.scoped);
  return {
    open,
    close: () => (closing ??= Effect.runPromise(Scope.close(owner, Exit.void))),
  };
}
