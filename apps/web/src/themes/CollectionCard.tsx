import { Checkbox } from "../ui/Checkbox";
import { useState } from "react";
import { type ThemeEntry, appearances, type Appearance, defaultTheme } from "@w-code/themes";
import { isLocked } from "@w-code/policy";
import { Copy, PenLine, Trash2, Upload, Sun, Moon } from "@w-code/icons";
import type { SettingsController } from "../settings/preferences";
import { t } from "../i18n";
import { Modal, DialogButton, DialogActions, Popover } from "../ui/dialogs";
import { Circle } from "./Preview";

// As in T3 Code, a theme extension can supply several options for either appearance.
export function CollectionCard({
  variants,
  chosen,
  controller,
  duplicate,
  edit,
  exportTheme,
}: {
  variants: ThemeEntry[];
  chosen: Record<Appearance, ThemeEntry>;
  controller: SettingsController;
  duplicate: (theme: ThemeEntry) => void;
  edit: (theme: ThemeEntry) => void;
  exportTheme: (theme: ThemeEntry) => void;
}) {
  const [picker, open] = useState<{ anchor: HTMLElement; mode: Appearance }>();
  const [removing, choose] = useState<string[]>();
  const { write, stored, appearance } = controller;
  const name = variants[0].collection!.name;
  const modes = appearances.filter((mode) => variants.some((theme) => theme[mode]));
  const selected = (mode: Appearance) =>
    variants.includes(chosen[mode]) ? chosen[mode] : variants.find((item) => item[mode])!;
  const current = selected(appearance) ?? variants[0];
  const locked = (mode: Appearance) =>
    isLocked(stored.policy, (mode + "Theme") as "lightTheme" | "darkTheme");
  function apply(item: ThemeEntry, mode: Appearance) {
    open(undefined);
    write("device", { [mode + "Theme"]: item.id });
  }
  function remove(ids: string[]) {
    const reset = appearances.filter((mode) => ids.includes(chosen[mode].id));
    write("device", {
      customThemes: Object.fromEntries(ids.map((id) => [id, null])),
      ...Object.fromEntries(reset.map((mode) => [mode + "Theme", defaultTheme[mode]])),
    });
    choose(undefined);
  }
  return (
    <div className="theme-card" role="group" aria-label={name}>
      <div className="theme-circles">
        {modes.map((mode) => {
          const item = selected(mode);
          const options = variants.filter((theme) => theme[mode]);
          const active = chosen[mode] === item;
          return (
            <div key={mode} className="collection-half">
              <button
                aria-pressed={active}
                disabled={locked(mode)}
                aria-label={mode === "light" ? t("Choose light variant") : t("Choose dark variant")}
                data-tip={item.name}
                onClick={(e) =>
                  options.length === 1 ? apply(item, mode) : open({ anchor: e.currentTarget, mode })
                }
              >
                <Circle palette={item[mode]!} mode={mode} />
                {active && (mode === "light" ? <Sun /> : <Moon />)}
              </button>
              <small className="clip">{item.name}</small>
            </div>
          );
        })}
      </div>
      {picker && (
        <Popover
          label={name}
          anchor={picker.anchor}
          onClose={() => open(undefined)}
          className="theme-options"
        >
          {variants
            .filter((item) => item[picker.mode])
            .map((item) => (
              <button
                key={item.id}
                aria-pressed={chosen[picker.mode] === item}
                onClick={() => apply(item, picker.mode)}
              >
                <Circle mode={picker.mode} palette={item[picker.mode]!} />
                {item.name}
              </button>
            ))}
        </Popover>
      )}
      <div className="theme-foot">
        <button
          className="theme-use"
          disabled={modes.every(locked)}
          onClick={() =>
            write(
              "device",
              Object.fromEntries(
                modes.filter((mode) => !locked(mode)).map((mode) => [mode + "Theme", selected(mode).id]),
              ),
            )
          }
        >
          <span className="clip">{name}</span>
        </button>
        <button
          data-tip
          aria-label={t("Duplicate {name}", { name: current.name })}
          onClick={() => duplicate(current)}
        >
          <Copy />
        </button>
        <button
          data-tip
          aria-label={t("Edit {name}", { name: current.name })}
          onClick={() => edit(current)}
        >
          <PenLine />
        </button>
        <button
          data-tip
          aria-label={t("Export {name}", { name: current.name })}
          onClick={() => exportTheme(current)}
        >
          <Upload />
        </button>
        <button data-tip aria-label={t("Remove themes")} onClick={() => choose([])}>
          <Trash2 />
        </button>
      </div>
      {removing && (
        <Modal label={t("Remove themes")} className="theme-remove" close={() => choose(undefined)}>
          <h2>{t("Remove themes from {name}?", { name })}</h2>
          <div className="scroll">
            {variants.map((item) => (
              <label key={item.id}>
                <Checkbox
                  checked={removing.includes(item.id)}
                  onChange={(e) =>
                    choose(
                      e.target.checked
                        ? [...removing, item.id]
                        : removing.filter((id) => id !== item.id),
                    )
                  }
                />
                {item.name}
              </label>
            ))}
          </div>
          <DialogActions>
            <DialogButton onClick={() => choose(undefined)}>{t("Cancel")}</DialogButton>
            <DialogButton disabled={!removing.length} onClick={() => remove(removing)}>
              {t("Remove selected ({count})", { count: removing.length })}
            </DialogButton>
          </DialogActions>
        </Modal>
      )}
    </div>
  );
}
