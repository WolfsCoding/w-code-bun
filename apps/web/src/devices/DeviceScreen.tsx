import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { maxDeviceText, type Device, type DeviceAction, type DeviceKey } from "@w-code/devices";
import * as Effect from "effect/Effect";
import { runtime, deviceFrame } from "../app/api";
import { callEffect, invalidResponse, post } from "../app/transport";
import { playVideo } from "./video";

/** Milliseconds from the start of one picture to the next. */
const pace = 150;
function visibility(hidden: boolean) {
  return Effect.callback<void>((resume) => {
    const remove = () => document.removeEventListener("visibilitychange", changed);
    function changed() {
      if (document.hidden !== hidden) return;
      remove();
      resume(Effect.void);
    }
    document.addEventListener("visibilitychange", changed);
    changed();
    return Effect.sync(remove);
  });
}
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const keys: Record<string, DeviceKey> = {
  Backspace: "delete",
  Escape: "back",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

const isMove = (action: DeviceAction) => action.type === "touch" && action.phase === "move";
/** Sends actions in order, one at a time. What was typed meanwhile goes along in one piece. */
export function useDeviceInput(id: string, failed: (problem: string) => void) {
  const queue = useRef<{ items: DeviceAction[]; busy: boolean }>({ items: [], busy: false });
  return (action: DeviceAction) => {
    const { current } = queue;
    const last = current.items.at(-1);
    if (action.type === "text") {
      let text = action.text;
      if (last?.type === "text") {
        text = last.text + text;
        current.items.pop();
      }
      for (let end; text; text = text.slice(end)) {
        end = maxDeviceText;
        if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) end--;
        current.items.push({ type: "text", text: text.slice(0, end) });
      }
    } else if (isMove(action) && last && isMove(last)) current.items.splice(-1, 1, action);
    else current.items.push(action);
    if (current.busy) return Promise.resolve();
    current.busy = true;
    failed("");
    return runtime.runPromise(
      Effect.gen(function* () {
        for (let next; (next = current.items.shift());) yield* callEffect("deviceAction", id, next);
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            current.items = [];
            failed(message(error));
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            current.busy = false;
          }),
        ),
      ),
    );
  };
}

/** The live screen of a device. It takes clicks, drags, the wheel and typing. */
export function DeviceScreen({
  device,
  visible,
  send,
  onShape,
}: {
  device: Device;
  visible: boolean;
  send: (action: DeviceAction) => void;
  onShape?: (wide: boolean) => void;
}) {
  const { id, name, platform, usable } = device;
  const canvas = useRef<HTMLCanvasElement>(null);
  const typed = useRef<HTMLTextAreaElement>(null);
  const [problem, setProblem] = useState("");
  const [loaded, setLoaded] = useState(false);
  /** Whether the screen comes as video. A finger is then followed as it moves. */
  const filming = useRef(false);
  const press = useRef<{ x: number; y: number; at: number; live: boolean } | null>(null);
  const wheel = useRef({ delta: 0, timer: 0 });

  useEffect(() => {
    if (!visible) return;
    let film = "VideoDecoder" in window;
    /** Paints the picture after `turns` quarter turns clockwise. */
    function paint(picture: CanvasImageSource, w: number, h: number, turns = 0) {
      const to = canvas.current;
      if (!to) return;
      const [width, height] = turns % 2 ? [h, w] : [w, h];
      if (to.width !== width || to.height !== height) {
        to.width = width;
        to.height = height;
      }
      const context = to.getContext("2d")!;
      context.setTransform(1, 0, 0, 1, width / 2, height / 2);
      context.rotate((turns * Math.PI) / 2);
      context.drawImage(picture, -w / 2, -h / 2, w, h);
      setLoaded(true);
      setProblem("");
      onShape?.(width > height);
    }
    const video = Effect.gen(function* () {
      const response = yield* post("deviceVideo", [id]);
      return yield* Effect.acquireUseRelease(
        Effect.try({ try: () => response.body!.getReader(), catch: invalidResponse }),
        (reader) =>
          Effect.tryPromise({
            try: (signal) =>
              playVideo(reader, (frame, turns) => {
                if (signal.aborted) return;
                filming.current = true;
                paint(frame, frame.displayWidth, frame.displayHeight, turns);
              }),
            catch: invalidResponse,
          }),
        (reader) =>
          Effect.tryPromise(() => reader.cancel()).pipe(
            Effect.ignore,
            Effect.ensuring(
              Effect.sync(() => {
                reader.releaseLock();
                filming.current = false;
              }),
            ),
          ),
      );
    }).pipe(Effect.orElseSucceed(() => false));
    const picture = Effect.gen(function* () {
      const response = yield* post("deviceFrame", [id]);
      const blob = yield* Effect.tryPromise({ try: () => response.blob(), catch: invalidResponse });
      yield* Effect.acquireUseRelease(
        Effect.tryPromise({ try: () => createImageBitmap(blob), catch: invalidResponse }),
        (frame) => Effect.sync(() => paint(frame, frame.width, frame.height)),
        (frame) => Effect.sync(() => frame.close()),
      );
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          setProblem(message(error));
          yield* Effect.sleep(1000);
        }),
      ),
    );
    return runtime.runCallback(
      Effect.gen(function* () {
        while (true) {
          yield* visibility(false);
          if (film) {
            // A hidden window pauses video. A device without video falls back to screenshots.
            film = yield* Effect.raceFirst(video, visibility(true).pipe(Effect.as(true)));
            continue;
          }
          const started = performance.now();
          yield* picture;
          yield* Effect.sleep(Math.max(0, pace - (performance.now() - started)));
        }
      }),
    );
  }, [id, visible]);

  function place(e: { clientX: number; clientY: number }) {
    const box = canvas.current!.getBoundingClientRect();
    const share = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 10000) / 10;
    return {
      x: share((e.clientX - box.left) / box.width),
      y: share((e.clientY - box.top) / box.height),
    };
  }
  function down(e: PointerEvent) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const live = filming.current;
    press.current = { ...place(e), at: e.timeStamp, live };
    if (live) send({ type: "touch", phase: "down", ...place(e) });
    // A finger's focus would open the keyboard of a phone with every tap.
    if (e.pointerType === "touch") return;
    Object.assign(typed.current!.style, { left: e.clientX + "px", top: e.clientY + "px" });
    typed.current!.focus();
  }
  function release(e: PointerEvent) {
    const from = press.current;
    press.current = null;
    if (!from) return;
    const to = place(e);
    if (from.live) return send({ type: "touch", phase: "up", ...to });
    if (e.type === "pointercancel") return;
    const held = Math.round(e.timeStamp - from.at);
    if (Math.hypot(to.x - from.x, to.y - from.y) < 12)
      return send({ type: held < 500 ? "tap" : "longPress", x: from.x, y: from.y });
    const ms = Math.min(3000, Math.max(80, held));
    send({ type: "swipe", x: from.x, y: from.y, toX: to.x, toY: to.y, ms });
  }
  function scroll(e: React.WheelEvent) {
    const at = place(e);
    const { current } = wheel;
    current.delta += e.deltaY;
    clearTimeout(current.timer);
    current.timer = window.setTimeout(() => {
      const height = canvas.current?.clientHeight || 1;
      const toY = Math.min(990, Math.max(10, at.y - (current.delta / height) * 1000));
      current.delta = 0;
      send({ type: "swipe", ...at, toX: at.x, toY, ms: 250 });
    }, 80);
  }
  function key(e: KeyboardEvent) {
    // Shortcuts belong to W Code, and Tab leaves the screen.
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey) return;
    if (keys[e.key]) send({ type: "key", key: keys[e.key] });
    else if (e.key === "Enter") send({ type: "text", text: "\n" });
    // What a key writes comes as input, also from an input method or a dead key.
    else return void (e.key.length === 1 && e.stopPropagation());
    e.preventDefault();
    e.stopPropagation();
  }
  function type() {
    const text = typed.current!.value;
    typed.current!.value = "";
    if (text) send({ type: "text", text });
  }
  return (
    <div
      className="device-screen"
      role="application"
      aria-label={
        "Screen of " +
        name +
        (usable ? ". Click, drag and type to use it." : "") +
        (usable && platform === "android" ? " Escape goes back." : "")
      }
    >
      {usable && (
        <textarea
          ref={typed}
          aria-label={"Type on " + name}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onKeyDown={key}
          onPaste={(e) => e.stopPropagation()}
          onInput={(e) => !(e.nativeEvent as InputEvent).isComposing && type()}
          onCompositionEnd={type}
        />
      )}
      <canvas
        ref={canvas}
        hidden={!loaded}
        onPointerDown={usable ? down : undefined}
        // The keyboard stays with the field that takes the typing.
        onMouseDown={(e) => e.preventDefault()}
        onPointerMove={(e) => press.current?.live && send({ type: "touch", phase: "move", ...place(e) })}
        onPointerUp={release}
        onPointerCancel={release}
        onWheel={usable ? scroll : undefined}
      />
      {!loaded && !problem && <p role="status">Opening device…</p>}
      {problem && <p role="alert">{problem}</p>}
    </div>
  );
}

/** The current screen as an attachment, scaled like other pictures. */
export async function screenshot(device: Device) {
  const picture = await createImageBitmap(await deviceFrame(device.id));
  const scale = Math.min(1, 2000 / Math.max(picture.width, picture.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(picture.width * scale);
  canvas.height = Math.round(picture.height * scale);
  canvas.getContext("2d")!.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  return { name: device.name + ".jpg", image: canvas.toDataURL("image/jpeg", 0.9) };
}
