import { useRef, useState } from "react";
import { Palette, X } from "@w-code/icons";
import { t } from "../i18n";
import { Button } from "./Button";
import { fromHsv, readHex, toHsv, type Hsv } from "./color";
import { ColorPlane, HueSlider } from "./ColorControls";
import { Popover } from "./popover";
import { TextField } from "./TextField";
import "./ui.css";

const FALLBACK = "#2563eb";

type PanelProps = {
  label: string;
  value: string;
  swatches: readonly string[];
  onChange: (hex: string, settled: boolean) => void;
  /** Takes the color as it is. Absent once there is one. */
  add?: (hex: string) => void;
};
function Panel({ label, value, swatches, onChange, add }: PanelProps) {
  // Hex forgets the hue of a gray, so the thumbs keep their own position.
  const [color, setColor] = useState(() => toHsv(value));
  const [text, setText] = useState<string>();
  const [offered] = useState(() => [...new Set(swatches)]);
  const unsettled = useRef<string>(undefined);
  const shown = fromHsv(color);
  function pick(next: Hsv, more = false) {
    const hex = fromHsv(next);
    setColor(next);
    setText(undefined);
    unsettled.current = more ? hex : undefined;
    onChange(hex, !more);
  }
  function settle() {
    const hex = unsettled.current;
    unsettled.current = undefined;
    if (hex) onChange(hex, true);
  }
  return (
    <>
      <ColorPlane
        label={t("{label} saturation and brightness", { label })}
        value={color}
        onChange={pick}
        onEnd={settle}
      />
      <div className="wc-color-panel">
        <HueSlider
          label={t("{label} hue", { label })}
          value={color.h}
          onChange={(h, dragging) => pick({ ...color, h }, dragging)}
          onEnd={settle}
        />
        <TextField
          size="sm"
          code
          aria-label={t("{label} hex", { label })}
          aria-invalid={text !== undefined && !readHex(text)}
          autoComplete="off"
          spellCheck={false}
          value={text ?? shown}
          onChange={(e) => {
            const hex = readHex(e.target.value);
            // "#abc" is a color, and also the start of a longer one.
            if (hex) pick(toHsv(hex), true);
            setText(e.target.value);
          }}
          onBlur={() => {
            setText(undefined);
            settle();
          }}
        />
        {offered.length > 0 && (
          <div className="wc-color-swatches" role="group" aria-label={t("Swatches")}>
            {offered.map((hex) => (
              <button
                key={hex}
                type="button"
                data-tip
                aria-label={hex}
                aria-pressed={hex === shown}
                style={{ background: hex }}
                onClick={() => pick(toHsv(hex))}
              />
            ))}
          </div>
        )}
        {add && <Button onClick={() => add(shown)}>{t("Add color")}</Button>}
      </div>
    </>
  );
}

type Props = {
  /** What the color is for, such as "Background". */
  label: string;
  /** Six-digit hex, like every color this hands to onChange. Absent while no color is set. */
  value: string | undefined;
  swatches?: readonly string[];
  /** Runs on every step of a drag or of typing. The last step of each pick is settled. */
  onChange: (hex: string, settled: boolean) => void;
  /** Offers to clear the color. */
  onClear?: () => void;
  /** Returns what puts everything back when Escape drops the pick. Without it Escape keeps the pick. */
  onOpen?: () => () => void;
};
/** A button that shows a color and opens the app's own picker for it. */
export function ColorPicker({ label, value, swatches = [], onChange, onClear, onOpen }: Props) {
  const [popup, show] = useState<{ anchor: HTMLElement; restore?: () => void }>();
  // Shown until the owner hands the pick back as the value.
  const [draft, setDraft] = useState<{ color?: string; base?: string; settled: boolean }>();
  if (draft && draft.base !== value) setDraft(undefined);
  const shown = draft && draft.base === value ? draft.color : value;
  const name = t("{label} color", { label });
  function change(color: string, settled: boolean) {
    setDraft({ color, base: value, settled });
    onChange(color, settled);
  }
  function close() {
    show(undefined);
    if (draft?.color && !draft.settled) change(draft.color, true);
  }
  return (
    <>
      <Button
        size="icon-sm"
        variant="outline"
        data-tip
        aria-label={name}
        aria-haspopup="dialog"
        aria-expanded={!!popup}
        onClick={(e) => (popup ? close() : show({ anchor: e.currentTarget, restore: onOpen?.() }))}
      >
        {shown ? <i className="wc-color-dot" style={{ backgroundColor: shown }} /> : <Palette />}
      </Button>
      {popup && (
        <Popover
          anchor={popup.anchor}
          align="end"
          label={name}
          className="wc-color"
          onClose={close}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.repeat) return;
            if (e.key === "Escape" && popup.restore) {
              e.preventDefault();
              e.stopPropagation();
              popup.restore();
              setDraft(undefined);
              show(undefined);
            }
            if (e.key !== "Enter") return;
            // The picker can sit in a form, which Enter in a field would submit.
            e.preventDefault();
            if (e.target instanceof HTMLButtonElement) e.target.click();
            close();
          }}
        >
          <Panel
            label={label}
            value={shown ?? FALLBACK}
            swatches={swatches}
            onChange={change}
            add={
              shown
                ? undefined
                : (color) => {
                    change(color, true);
                    show(undefined);
                  }
            }
          />
          {shown && onClear && (
            <div className="wc-color-clear">
              <Button
                size="compact"
                variant="muted"
                onClick={() => {
                  setDraft({ base: value, settled: true });
                  onClear();
                  show(undefined);
                }}
              >
                <X />
                {t("Clear color")}
              </Button>
            </div>
          )}
        </Popover>
      )}
    </>
  );
}
