import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { touches, type Device, type DeviceAction, type DeviceKey } from "../../../packages/devices";
import { call, deviceFrame } from "../app/api";

/** Milliseconds from the start of one picture to the next. */
const pace = 150;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const keys: Record<string, DeviceKey> = {
  Backspace: "delete",
  Escape: "back",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

/** Sends actions in order, one at a time. What was typed meanwhile goes along in one piece. */
export function useDeviceInput(id: string, failed: (problem: string) => void) {
  const queue = useRef<{ items: DeviceAction[]; busy: boolean }>({ items: [], busy: false });
  return async (action: DeviceAction) => {
    const { current } = queue;
    const last = current.items.at(-1);
    if (action.type === "text" && last?.type === "text")
      current.items.splice(-1, 1, { type: "text", text: last.text + action.text });
    else current.items.push(action);
    if (current.busy) return;
    current.busy = true;
    failed("");
    try {
      for (let next; (next = current.items.shift());) await call("deviceAction", id, next);
    } catch (error) {
      current.items = [];
      failed(message(error));
    } finally {
      current.busy = false;
    }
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
  const { id, name, platform } = device;
  const image = useRef<HTMLImageElement>(null);
  const [problem, setProblem] = useState("");
  const [loaded, setLoaded] = useState(false);
  const press = useRef<{ x: number; y: number; at: number } | null>(null);
  const wheel = useRef({ delta: 0, timer: 0 });
  const usable = touches(platform);

  useEffect(() => {
    if (!visible) return;
    let live = true;
    let shown = "";
    const seen = () =>
      new Promise<void>((resolve) => {
        if (!document.hidden) return resolve();
        document.addEventListener("visibilitychange", () => resolve(), { once: true });
      });
    void (async () => {
      while (live) {
        await seen();
        const started = performance.now();
        try {
          const url = URL.createObjectURL(await deviceFrame(id));
          const picture = image.current;
          if (!live || !picture) return URL.revokeObjectURL(url);
          picture.src = url;
          await picture.decode().catch(() => {});
          URL.revokeObjectURL(shown);
          shown = url;
          setLoaded(true);
          setProblem("");
          onShape?.(picture.naturalWidth > picture.naturalHeight);
        } catch (error) {
          if (!live) return;
          setProblem(message(error));
          await wait(1000);
        }
        await wait(Math.max(0, pace - (performance.now() - started)));
      }
    })();
    return () => {
      live = false;
      URL.revokeObjectURL(shown);
    };
  }, [id, visible]);

  function place(e: { clientX: number; clientY: number }) {
    const box = image.current!.getBoundingClientRect();
    const share = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 10000) / 10;
    return {
      x: share((e.clientX - box.left) / box.width),
      y: share((e.clientY - box.top) / box.height),
    };
  }
  function release(e: PointerEvent) {
    const from = press.current;
    press.current = null;
    if (!from) return;
    const to = place(e);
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
      const height = image.current?.clientHeight || 1;
      const toY = Math.min(990, Math.max(10, at.y - (current.delta / height) * 1000));
      current.delta = 0;
      send({ type: "swipe", ...at, toX: at.x, toY, ms: 250 });
    }, 80);
  }
  function type(e: KeyboardEvent) {
    // Shortcuts belong to W Code, and Tab leaves the screen.
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey) return;
    if (keys[e.key]) send({ type: "key", key: keys[e.key] });
    else if (e.key === "Enter") send({ type: "text", text: "\n" });
    else if ([...e.key].length === 1) send({ type: "text", text: e.key });
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  return (
    <div
      className="device-screen"
      role="application"
      aria-label={
        "Screen of " + name + (usable ? ". Click, drag and type to use it. Escape goes back." : "")
      }
      tabIndex={usable ? 0 : undefined}
      onKeyDown={usable ? type : undefined}
      onPaste={
        usable
          ? (e) => {
              const text = e.clipboardData.getData("text/plain").replaceAll("\r", "");
              if (text) send({ type: "text", text });
              e.preventDefault();
              e.stopPropagation();
            }
          : undefined
      }
    >
      <img
        ref={image}
        alt=""
        hidden={!loaded}
        draggable={false}
        onPointerDown={
          usable
            ? (e) => {
                if (e.button !== 0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                press.current = { ...place(e), at: e.timeStamp };
              }
            : undefined
        }
        onPointerUp={release}
        onPointerCancel={() => (press.current = null)}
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
