import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { t } from "../i18n";
import { unit, type Hsv } from "./color";
import "./controls.css";

type Props<Value> = {
  label: string;
  value: Value;
  onChange: (value: Value) => void;
  /** Called when a drag ends. */
  onEnd?: () => void;
};

function useDrag(update: (x: number, y: number) => void, onEnd?: () => void) {
  const thumb = useRef<HTMLSpanElement>(null);
  const grip = useRef<{ id: number; x: number; y: number; width: number; height: number }>(undefined);
  const [dragging, setDragging] = useState(false);
  function move(e: PointerEvent<HTMLElement>) {
    const held = grip.current;
    if (held?.id !== e.pointerId) return;
    const box = e.currentTarget.getBoundingClientRect();
    update(
      unit((e.clientX - box.left - held.x) / (box.width - held.width)),
      unit((e.clientY - box.top - held.y) / (box.height - held.height)),
    );
  }
  function stop(e: PointerEvent<HTMLElement>) {
    if (grip.current?.id !== e.pointerId) return;
    grip.current = undefined;
    setDragging(false);
    onEnd?.();
  }
  return {
    thumb,
    dragging,
    handlers: {
      onPointerDown(e: PointerEvent<HTMLElement>) {
        if (grip.current || e.button) return;
        e.preventDefault();
        // The thumb keeps the point it was grabbed at.
        const box = e.target === thumb.current ? thumb.current!.getBoundingClientRect() : new DOMRect();
        grip.current = {
          id: e.pointerId,
          x: box.width && e.clientX - box.left,
          y: box.height && e.clientY - box.top,
          width: box.width,
          height: box.height,
        };
        (e.currentTarget.querySelector("input") ?? e.currentTarget).focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
        if (!box.width) move(e);
      },
      onPointerMove: move,
      onPointerUp: stop,
      onPointerCancel: stop,
      onLostPointerCapture: stop,
    },
  };
}

/** T3 Code's ColorSaturationValuePlane. */
export function ColorPlane({ label, value, onChange, onEnd }: Props<Hsv>) {
  const { thumb, dragging, handlers } = useDrag((s, y) => onChange({ ...value, s, v: 1 - y }), onEnd);
  function press(e: KeyboardEvent, axis: "s" | "v") {
    const step = e.shiftKey ? 0.1 : 0.02;
    const next = {
      ArrowRight: value[axis] + step,
      ArrowUp: value[axis] + step,
      ArrowLeft: value[axis] - step,
      ArrowDown: value[axis] - step,
      Home: 0,
      End: 1,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    onChange({ ...value, [axis]: unit(next) });
  }
  const percent = { s: Math.round(value.s * 100), v: Math.round(value.v * 100) };
  return (
    <div
      className="wc-plane"
      role="group"
      aria-label={t("{label} saturation and brightness", { label })}
      style={{ backgroundColor: `hsl(${value.h} 100% 50%)` }}
      {...handlers}
    >
      {(["s", "v"] as const).map((axis) => (
        <label key={axis}>
          <input
            type="range"
            min={0}
            max={100}
            step="any"
            value={value[axis] * 100}
            aria-label={
              axis === "s" ? t("{label} saturation", { label }) : t("{label} brightness", { label })
            }
            aria-valuetext={percent[axis] + "%"}
            onKeyDown={(e) => press(e, axis)}
            onChange={(e) => onChange({ ...value, [axis]: e.target.valueAsNumber / 100 })}
          />
          <span aria-hidden="true">
            {axis === "s"
              ? t("Saturation {percent}%", { percent: percent.s })
              : t("Brightness {percent}%", { percent: percent.v })}
          </span>
        </label>
      ))}
      <span
        ref={thumb}
        className="wc-thumb"
        data-dragging={dragging}
        style={{ "--x": value.s, "--y": 1 - value.v } as CSSProperties}
      />
    </div>
  );
}

/** T3 Code's ColorHueSlider. */
export function HueSlider({ label, value, onChange, onEnd }: Props<number>) {
  const { thumb, dragging, handlers } = useDrag((x) => onChange(x * 360), onEnd);
  function press(e: KeyboardEvent) {
    const step = e.shiftKey ? 10 : 1;
    const next = {
      ArrowRight: value + step,
      ArrowUp: value + step,
      ArrowLeft: value - step,
      ArrowDown: value - step,
      Home: 0,
      End: 360,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    onChange(next < 0 || next > 360 ? (next + 360) % 360 : next);
  }
  return (
    <div
      className="wc-hue"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={Math.round(value)}
      onKeyDown={press}
      {...handlers}
    >
      <span
        ref={thumb}
        className="wc-thumb"
        data-dragging={dragging}
        style={{ "--x": value / 360, backgroundColor: `hsl(${value} 100% 50%)` } as CSSProperties}
      />
    </div>
  );
}
