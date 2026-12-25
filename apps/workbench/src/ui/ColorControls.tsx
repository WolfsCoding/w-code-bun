import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { t } from "../i18n";
import { moveThumb, unit, type Hsv } from "./color";
import "./controls.css";

type Props<Value> = {
  label: string;
  value: Value;
  onChange: (value: Value, dragging: boolean) => void;
  /** Called when a drag ends. */
  onEnd: () => void;
};

function useDrag(update: (x: number, y: number) => void, onEnd: () => void) {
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
    onEnd();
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
        e.currentTarget.focus({ preventScroll: true });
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

export function ColorPlane({ label, value, onChange, onEnd }: Props<Hsv>) {
  const { thumb, dragging, handlers } = useDrag(
    (s, y) => onChange({ ...value, s, v: 1 - y }, true),
    onEnd,
  );
  const saturation = Math.round(value.s * 100);
  return (
    <div
      className="wc-plane"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={saturation}
      aria-valuetext={t("Saturation {saturation}%, brightness {brightness}%", {
        saturation,
        brightness: Math.round(value.v * 100),
      })}
      style={{ backgroundColor: `hsl(${value.h} 100% 50%)` }}
      onKeyDown={(e) => {
        const next = moveThumb(value, e.key, e.shiftKey);
        if (!next) return;
        e.preventDefault();
        onChange(next, false);
      }}
      {...handlers}
    >
      <span
        ref={thumb}
        className="wc-thumb"
        data-dragging={dragging}
        style={{ "--x": value.s, "--y": 1 - value.v } as CSSProperties}
      />
    </div>
  );
}

export function HueSlider({ label, value, onChange, onEnd }: Props<number>) {
  const { thumb, dragging, handlers } = useDrag((x) => onChange(x * 360, true), onEnd);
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
    onChange(next < 0 || next > 360 ? (next + 360) % 360 : next, false);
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
