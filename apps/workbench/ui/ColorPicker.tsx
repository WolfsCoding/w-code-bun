import { useState, type PointerEvent } from "react";
import { Popover } from "../popover";
import { fromHsv, moveThumb, readHex, toHsv, unit, type Hsv } from "./color";
import "./ui.css";

type Props = {
  label: string;
  /** Six-digit hex, like every color this hands to onChange. */
  value: string;
  swatches: readonly string[];
  onChange: (hex: string) => void;
};

function Panel({ label, value, swatches, onChange }: Props) {
  // Hex forgets the hue of a gray, so the thumbs keep their own position.
  const [color, setColor] = useState(() => toHsv(value));
  const [text, setText] = useState<string>();
  const [offered] = useState(() => [...new Set(swatches)]);
  const current = fromHsv(color);
  function pick(next: Hsv) {
    setColor(next);
    setText(undefined);
    onChange(fromHsv(next));
  }
  function aim(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    pick({
      ...color,
      s: unit((e.clientX - box.left) / box.width),
      v: 1 - unit((e.clientY - box.top) / box.height),
    });
  }
  const percent = (part: number) => Math.round(part * 100);
  const pure = `hsl(${color.h} 100% 50%)`;
  return (
    <>
      <div
        className="wc-color-square"
        role="slider"
        tabIndex={0}
        aria-label={label + " saturation and brightness"}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent(color.s)}
        aria-valuetext={`Saturation ${percent(color.s)}%, brightness ${percent(color.v)}%`}
        style={{ backgroundColor: pure }}
        onKeyDown={(e) => {
          const next = moveThumb(color, e.key, e.shiftKey);
          if (!next) return;
          e.preventDefault();
          pick(next);
        }}
        onPointerDown={(e) => {
          if (e.button) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          aim(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) aim(e);
        }}
      >
        <span
          style={{ left: color.s * 100 + "%", top: (1 - color.v) * 100 + "%", background: current }}
        />
      </div>
      <input
        type="range"
        className="wc-color-hue"
        aria-label={label + " hue"}
        min={0}
        max={360}
        value={Math.round(color.h)}
        style={{ color: pure }}
        onChange={(e) => pick({ ...color, h: e.target.valueAsNumber })}
      />
      <input
        className="wc-color-hex"
        aria-label={label + " hex"}
        aria-invalid={text !== undefined && !readHex(text)}
        autoComplete="off"
        spellCheck={false}
        value={text ?? current}
        onChange={(e) => {
          const hex = readHex(e.target.value);
          if (hex) pick(toHsv(hex));
          setText(e.target.value);
        }}
        onBlur={() => setText(undefined)}
      />
      <div className="wc-color-swatches" role="group" aria-label="Swatches">
        {offered.map((hex) => (
          <button
            key={hex}
            type="button"
            data-tip
            aria-label={hex}
            aria-pressed={hex === current}
            style={{ background: hex }}
            onClick={() => pick(toHsv(hex))}
          />
        ))}
      </div>
    </>
  );
}

/** A button that shows a color and opens the app's own picker for it. */
export function ColorPicker({
  onOpen,
  ...props
}: Props & {
  /** Returns what puts everything back when Escape drops the pick. */
  onOpen: () => () => void;
}) {
  const [popup, show] = useState<{ anchor: HTMLElement; restore: () => void }>();
  const { label, value } = props;
  const name = label + " color";
  const close = () => show(undefined);
  return (
    <>
      <button
        type="button"
        className="wc-color-button"
        data-tip
        aria-label={name}
        aria-haspopup="dialog"
        aria-expanded={!!popup}
        style={{ background: value }}
        onClick={(e) => (popup ? close() : show({ anchor: e.currentTarget, restore: onOpen() }))}
      />
      {popup && (
        <Popover
          anchor={popup.anchor}
          align="end"
          label={name}
          className="wc-color"
          onClose={close}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.repeat) return;
            if (e.key === "Escape") popup.restore();
            if (e.key !== "Enter") return;
            // The picker can sit in a form, which Enter in a field would submit.
            e.preventDefault();
            if (e.target instanceof HTMLButtonElement) e.target.click();
            close();
          }}
        >
          <Panel {...props} />
        </Popover>
      )}
    </>
  );
}
