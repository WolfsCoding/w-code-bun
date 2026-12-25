import { useEffect, useId, useState, type PointerEvent } from "react";
import {
  appearances,
  deriveColors,
  editColor,
  isDerived,
  library,
  maxThemeCss,
  maxThemeName,
  paletteLook,
  parseColor,
  roleGroups,
  toHex,
  withColors,
  type Appearance,
  type Colors,
  type Look,
  type Palette,
  type RoleField,
} from "@w-code/themes";
import type { ImportedTheme } from "@w-code/themes/files";
import { Checkbox } from "../ui/Checkbox";
import { Modal } from "../ui/dialogs";
import { t } from "../i18n";
import { ColorPicker } from "../ui/ColorPicker";
import { Segments } from "../ui/Segments";
import { TextArea, TextField } from "../ui/TextField";

export type Draft = { name: string; mode: Appearance; css?: string } & Partial<
  Record<Appearance, Palette>
>;

const simpleFields: RoleField[] = [
  { role: "canvas", label: "Background" },
  { role: "accent", label: "Accent" },
];

function ColorField({
  label,
  value,
  swatches,
  change,
  open,
}: {
  label: string;
  value: string;
  swatches: string[];
  change: (hex: string) => void;
  open: () => () => void;
}) {
  const [text, setText] = useState<string>();
  return (
    <div className="theme-color">
      <span>{label}</span>
      <ColorPicker
        label={label}
        value={value.slice(0, 7)}
        swatches={swatches}
        onChange={(hex) => change(hex + value.slice(7))}
        onOpen={open}
      />
      <TextField
        size="sm"
        code
        aria-label={label}
        aria-invalid={text !== undefined && !parseColor(text)}
        spellCheck={false}
        value={text ?? value}
        onChange={(e) => {
          setText(e.target.value);
          const color = parseColor(e.target.value);
          if (color) change(toHex(color));
        }}
        onBlur={() => setText(undefined)}
      />
    </div>
  );
}

export function ThemeEditor({
  initial,
  created,
  preview,
  save,
  close,
}: {
  initial: Draft;
  created: boolean;
  preview: (look: Look | null) => void;
  save: (theme: ImportedTheme) => void;
  close: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  // Hand-tuned colors open one by one, so no edit replaces them by surprise.
  const [advanced, setAdvanced] = useState(
    () => !!initial.name && !appearances.every((mode) => !initial[mode] || isDerived(initial[mode])),
  );
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const nameId = useId();
  const { name, mode } = draft;
  const palette = draft[mode]!;
  const other = mode === "light" ? "dark" : "light";
  const groups = advanced ? roleGroups : [{ title: "", fields: simpleFields }];
  const swatches = groups.flatMap(({ fields }) =>
    fields.map(({ role }) => palette.colors[role].slice(0, 7)),
  );

  useEffect(() => preview(paletteLook(palette)), [palette]);
  useEffect(() => () => preview(null), []);

  const paint = (colors: Colors) =>
    setDraft((current) => ({ ...current, [mode]: withColors(current[mode]!, colors) }));
  function edit(role: RoleField["role"], value: string) {
    const { colors } = palette;
    if (advanced) return paint(editColor(colors, role, value));
    const seeds = { ...colors, [role]: value.slice(0, 7) };
    paint(deriveColors(seeds.canvas, seeds.accent));
  }
  function switchTo(next: Appearance) {
    const standard = library({}).find((theme) => theme.id === "t3-code")![next]!.colors;
    setDraft({
      ...draft,
      mode: next,
      [next]: draft[next] ?? { colors: deriveColors(standard.canvas, palette.colors.accent) },
    });
  }
  function drag(event: PointerEvent<HTMLElement>) {
    if (event.button) return;
    const start = { x: event.clientX - offset.x, y: event.clientY - offset.y };
    // The dialog stays put and its form moves, so this box is where the panel started.
    const { left, top, width } = event.currentTarget.closest("dialog")!.getBoundingClientRect();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    target.onpointermove = (move) =>
      setOffset({
        x: Math.min(innerWidth - width, Math.max(0, left + move.clientX - start.x)) - left,
        y: Math.min(innerHeight - 48, Math.max(0, top + move.clientY - start.y)) - top,
      });
    target.onlostpointercapture = () => (target.onpointermove = null);
  }

  return (
    <Modal
      label={created ? t("Create theme") : t("Edit theme")}
      className="theme-editor"
      dismissable={false}
      close={close}
    >
      <form
        style={{ translate: `${offset.x}px ${offset.y}px` }}
        onSubmit={(e) => {
          e.preventDefault();
          const { light, dark } = draft;
          const css = draft.css?.trim();
          save({
            name: name.trim(),
            ...(light && { light }),
            ...(dark && { dark }),
            ...(css && { css }),
          });
        }}
      >
        <header onPointerDown={drag}>
          <h2>{created ? t("Create theme") : t("Edit theme")}</h2>
        </header>
        <div className="theme-fields scroll">
          <label htmlFor={nameId}>{t("Name")}</label>
          <TextField
            id={nameId}
            data-initial-focus
            required
            pattern=".*\S.*"
            maxLength={maxThemeName}
            placeholder={t("My theme")}
            autoComplete="off"
            value={name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
          <Segments
            fill
            label={t("Theme version")}
            value={mode}
            options={appearances.map((value) => [
              value,
              value === "light"
                ? draft.light
                  ? t("Light")
                  : t("Add Light")
                : draft.dark
                  ? t("Dark")
                  : t("Add Dark"),
            ])}
            onChange={switchTo}
          />
          {groups.map(({ title, fields }) => (
            <fieldset key={title} aria-label={title ? t(title) : t("Colors")}>
              {title && <h3>{t(title)}</h3>}
              {fields.map(({ role, label }) => (
                <ColorField
                  key={mode + role}
                  label={t(label)}
                  value={palette.colors[role]}
                  swatches={swatches}
                  change={(value) => edit(role, value)}
                  // One pick can move many colors, so Escape brings back the whole draft.
                  open={() => () => setDraft(draft)}
                />
              ))}
            </fieldset>
          ))}
          {!advanced && <p>{t("Every other color follows from these two.")}</p>}
          <label className="theme-advanced">
            {t("Set each color")}
            <Checkbox checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} />
          </label>
          <details className="theme-css" open={!!initial.css}>
            <summary>{t("Custom CSS")}</summary>
            <TextArea
              code
              aria-label={t("Custom CSS")}
              rows={8}
              spellCheck={false}
              maxLength={maxThemeCss}
              placeholder={".composer {\n  border-radius: 4px;\n}"}
              value={draft.css ?? ""}
              onChange={(e) => setDraft({ ...draft, css: e.target.value })}
            />
            <p>
              {t(
                "It is applied when you save, and you then have 15 seconds to keep it. It cannot load files from the internet.",
              )}
            </p>
          </details>
          {draft[other] && (
            <button
              type="button"
              className="pref-action"
              onClick={() => setDraft({ ...draft, mode: other, [mode]: undefined })}
            >
              {mode === "light" ? t("Remove light version") : t("Remove dark version")}
            </button>
          )}
        </div>
        <footer>
          <button type="button" className="pref-action" onClick={close}>
            {t("Cancel")}
          </button>
          <button className="pref-action primary">
            {created ? t("Create theme") : t("Save theme")}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
