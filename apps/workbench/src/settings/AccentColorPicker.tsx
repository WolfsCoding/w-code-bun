import { useRef, useState } from "react";
import { Palette, X } from "@w-code/icons";
import { t } from "../i18n";
import { Button } from "../ui/Button";
import { fromHsv, toHsv, type Hsv } from "../ui/color";
import { ColorPlane, HueSlider } from "../ui/ColorControls";
import { Popover } from "../ui/popover";

const FALLBACK = "#2563eb";

type PanelProps = {
  value: string;
  preview: (color: string) => void;
  commit: (color: string) => void;
  /** Takes the color as it is. Absent once there is one. */
  add?: (color: string) => void;
};
function Panel({ value, preview, commit, add }: PanelProps) {
  // Hex forgets the hue of a gray, so the thumbs keep their own position.
  const [color, setColor] = useState(() => toHsv(value));
  const [text, setText] = useState<string>();
  const shown = fromHsv(color);
  // A drag is saved once, on release. A key press has no release, so it is saved at once.
  const drag = useRef<string>(undefined);
  function change(next: Hsv) {
    setColor(next);
    setText(undefined);
    const hex = fromHsv(next);
    if (drag.current === undefined) return commit(hex);
    drag.current = hex;
    preview(hex);
  }
  const start = () => {
    drag.current = shown;
  };
  function end() {
    const hex = drag.current;
    drag.current = undefined;
    if (hex !== undefined) commit(hex);
  }
  return (
    <>
      <div onPointerDownCapture={(e) => e.button === 0 && start()}>
        <ColorPlane label={t("Accent color")} value={color} onChange={change} onEnd={end} />
      </div>
      <div className="accent-panel">
        <div onPointerDownCapture={(e) => e.button === 0 && start()}>
          <HueSlider
            label={t("Accent color hue")}
            value={color.h}
            onChange={(h) => change({ ...color, h })}
            onEnd={end}
          />
        </div>
        <input
          type="text"
          aria-label={t("Custom hex accent color")}
          autoComplete="off"
          spellCheck={false}
          value={text ?? shown}
          onChange={(e) => {
            const hex = e.target.value;
            setText(hex);
            if (!/^#[\da-f]{6}$/i.test(hex)) return;
            setColor(toHsv(hex));
            commit(hex.toLowerCase());
          }}
          onBlur={() => setText(undefined)}
        />
        {add && <Button onClick={() => add(shown)}>{t("Add color")}</Button>}
      </div>
    </>
  );
}

type Props = {
  name: string;
  value: string | undefined;
  save: (color: string | undefined) => void;
};
/** T3 Code's ProviderAccentColorPicker. */
export function AccentColorPicker({ name, value, save }: Props) {
  const [anchor, open] = useState<HTMLElement>();
  // Shown while the color is dragged or on its way to the host.
  const [draft, setDraft] = useState<{ color?: string; base?: string; dragged: boolean }>();
  if (draft && draft.base !== value) setDraft(undefined);
  const shown = draft && draft.base === value ? draft.color : value;
  function commit(color: string | undefined) {
    setDraft({ color, base: value, dragged: false });
    save(color);
  }
  function close() {
    open(undefined);
    if (draft?.dragged) commit(draft.color);
  }
  return (
    <>
      <Button
        size="icon-sm"
        variant="outline"
        data-tip={t("Accent color")}
        aria-label={
          shown
            ? t("Change accent color for {name}", { name })
            : t("Add accent color for {name}", { name })
        }
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(e) => (anchor ? close() : open(e.currentTarget))}
      >
        {shown ? <i className="accent-dot" style={{ backgroundColor: shown }} /> : <Palette />}
      </Button>
      {anchor && (
        <Popover
          anchor={anchor}
          align="start"
          label={t("Accent color")}
          className="accent-popover"
          initialFocus="surface"
          onClose={close}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
            // The picker can sit in a form, which Enter in a field would submit.
            e.preventDefault();
            close();
          }}
        >
          <Panel
            value={shown ?? FALLBACK}
            preview={(color) => setDraft({ color, base: value, dragged: true })}
            commit={commit}
            add={
              shown
                ? undefined
                : (color) => {
                    commit(color);
                    open(undefined);
                  }
            }
          />
          {shown && (
            <div className="accent-clear">
              <Button
                size="compact"
                variant="muted"
                onClick={() => {
                  commit(undefined);
                  open(undefined);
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
