import { useState } from "react";
import { flushSync } from "react-dom";
import { Copy, Moon, Paintbrush, PenLine, Plus, Sun, Trash2, Upload } from "@w-code/icons";
import {
  appearances,
  defaultTheme,
  freeId,
  library,
  maxCustomThemes,
  type CustomThemes,
  modesOf,
  themeFor,
  type Appearance,
  type ThemeEntry,
} from "@w-code/themes";
import { isLocked } from "@w-code/policy";
import { ManagedBy } from "../policy/Managed";
import { serializeTheme, type ImportedTheme } from "@w-code/themes/files";
import { ConfirmDialog } from "../ui/dialogs";
import type { SettingsController } from "../settings/preferences";
import { Circle, Wireframe } from "./Preview";
import { CollectionCard } from "./CollectionCard";
import { CssRow } from "./ThemeCss";
import { ThemeEditor, type Draft } from "./ThemeEditor";
import { ThemeImport } from "./ThemeImport";
import "./themes.css";

type Layer =
  | { kind: "edit"; draft: Draft; id?: string }
  | { kind: "import" }
  | { kind: "remove"; theme: ThemeEntry };

function download(name: string, text: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}

export function ThemeSection({
  controller,
  desktop,
}: {
  controller: SettingsController;
  desktop: boolean;
}) {
  const { preferences, appearance, write } = controller;
  const { mode, customThemes } = preferences;
  const [layer, setLayer] = useState<{ opener: Element | null } & Layer>();
  const [status, setStatus] = useState("");
  const chosen = {
    light: themeFor(preferences.lightTheme, "light", customThemes),
    dark: themeFor(preferences.darkTheme, "dark", customThemes),
  };

  function show(next: Layer) {
    setStatus("");
    setLayer({ ...next, opener: document.activeElement });
  }
  function close() {
    const opener = layer?.opener;
    flushSync(() => setLayer(undefined));
    if (opener instanceof HTMLElement) opener.focus();
  }
  const assign = (theme: ThemeEntry, modes = modesOf(theme)) =>
    Object.fromEntries(modes.map((half) => [`${half}Theme`, theme.id]));
  function add(theme: ThemeEntry) {
    write("device", { customThemes: { [theme.id]: theme }, ...assign(theme) });
    controller.tryCss(theme.css && theme[appearance] ? theme.id : undefined);
    const modes = modesOf(theme);
    const { name } = theme;
    const saved = Object.hasOwn(customThemes, theme.id) ? `${name} updated.` : `${name} added.`;
    const use =
      modes.length > 1
        ? "It is now your light and dark theme."
        : modes[0] === "light"
          ? "It is now your light theme."
          : "It is now your dark theme.";
    setStatus(saved + " " + use);
  }
  function save(imported: ImportedTheme, id = freeId(imported.name, customThemes)) {
    add({ ...imported, id } as ThemeEntry);
  }
  function addMany(themes: ImportedTheme[], selected?: ImportedTheme) {
    const additions: CustomThemes = {};
    let activate = {};
    for (const theme of themes) {
      const id = freeId(theme.name, { ...customThemes, ...additions });
      const entry = { ...theme, id } as ThemeEntry;
      additions[id] = entry;
      if (theme === selected) activate = assign(entry);
    }
    if (Object.keys(customThemes).length + themes.length > maxCustomThemes) {
      close();
      setStatus(`The library can hold up to ${maxCustomThemes} custom themes.`);
      return;
    }
    write("device", { customThemes: additions, ...activate });
    close();
    setStatus(`${themes.length} themes added.`);
  }
  function remove(theme: ThemeEntry) {
    const reset = appearances.filter((half) => preferences[`${half}Theme`] === theme.id);
    write("device", {
      customThemes: { [theme.id]: null },
      ...Object.fromEntries(reset.map((half) => [`${half}Theme`, defaultTheme[half]])),
    });
    setStatus(`${theme.name} removed.`);
  }
  async function exportTheme(theme: ThemeEntry) {
    const text = serializeTheme(theme);
    // The desktop web view has no download handling.
    if (!desktop) return download(theme.id + ".json", text);
    try {
      await navigator.clipboard.writeText(text);
      setStatus(`${theme.name} copied as JSON.`);
    } catch (error) {
      setStatus("Could not copy the theme." + " " + String(error));
    }
  }
  const other = appearance === "light" ? "dark" : "light";
  const edit = (theme: Pick<ThemeEntry, Appearance | "css">, name: string, id?: string) =>
    show({
      kind: "edit",
      id,
      draft: {
        name,
        light: theme.light,
        dark: theme.dark,
        css: theme.css,
        mode: theme[appearance] ? appearance : other,
      },
    });
  const half = (value: Appearance) => chosen[value][value]!;
  const labels = { system: "System", light: "Light", dark: "Dark" };
  const only = { light: "Use for light mode only", dark: "Use for dark mode only" };
  const { policy } = controller.stored;
  const managed = policy &&
    (["mode", "lightTheme", "darkTheme"] as const).some((key) => isLocked(policy, key)) && (
      <ManagedBy policy={policy} />
    );
  const create = () => edit({ [appearance]: half(appearance) } as Pick<ThemeEntry, Appearance>, "");

  return (
    <>
      <section id="pref-mode" tabIndex={-1}>
        <div className="pref-heading">
          <h2>Color scheme</h2>
          {managed}
        </div>
        <div className="theme-modes" aria-label="Appearance mode" role="group">
          {(["system", "light", "dark"] as const).map((value) => (
            <button
              key={value}
              aria-pressed={mode === value}
              disabled={isLocked(policy, "mode")}
              onClick={() => write("device", { mode: value })}
            >
              <Wireframe panes={value === "system" ? appearances.map(half) : [half(value)]} />
              {labels[value]}
            </button>
          ))}
        </div>
      </section>
      <section id="pref-darkTheme" tabIndex={-1}>
        <div className="pref-heading theme-heading">
          <h2>Themes</h2>
          <p role="status">{status}</p>
          <button className="pref-action" onClick={create}>
            <Paintbrush />
            Create theme
          </button>
          <button className="pref-action" onClick={() => show({ kind: "import" })}>
            <Plus />
            Add theme
          </button>
        </div>
        <div className="theme-library">
          {library(customThemes).map((theme) => {
            const { id, name } = theme;
            if (theme.collection) {
              const variants = Object.values(customThemes).filter(
                (item) => item.collection?.id === theme.collection!.id,
              );
              if (variants[0] !== theme) return null;
              if (variants.length > 1)
                return (
                  <CollectionCard
                    key={id}
                    {...{ variants, chosen, controller }}
                    duplicate={(item) => edit(item, `${item.name} copy`)}
                    edit={(item) => edit(item, item.name, item.id)}
                    exportTheme={exportTheme}
                  />
                );
            }
            const modes = modesOf(theme);
            const custom = Object.hasOwn(customThemes, id);
            return (
              <div key={id} role="group" aria-label={name} className="theme-card">
                <div className="theme-circles">
                  {modes.map((value) => {
                    const active = chosen[value].id === id;
                    return (
                      <button
                        key={value}
                        aria-label={
                          value === "light" ? `Use ${name} light mode` : `Use ${name} dark mode`
                        }
                        data-tip={only[value]}
                        aria-pressed={active}
                        disabled={isLocked(policy, `${value}Theme`)}
                        onClick={() => write("device", assign(theme, [value]))}
                      >
                        <Circle palette={theme[value]!} mode={value} />
                        {active && (value === "light" ? <Sun /> : <Moon />)}
                      </button>
                    );
                  })}
                </div>
                <div className="theme-foot">
                  <button
                    className="theme-use"
                    data-tip={modes.length > 1 ? "Use for both light and dark" : only[modes[0]]}
                    disabled={modes.every((value) => isLocked(policy, `${value}Theme`))}
                    onClick={() => write("device", assign(theme))}
                  >
                    <span className="clip">{name}</span>
                  </button>
                  <button
                    data-tip="Duplicate theme"
                    aria-label={`Duplicate ${name}`}
                    onClick={() => edit(theme, `${name} copy`)}
                  >
                    <Copy />
                  </button>
                  {custom && (
                    <>
                      <button
                        data-tip="Edit theme"
                        aria-label={`Edit ${name}`}
                        onClick={() => edit(theme, name, id)}
                      >
                        <PenLine />
                      </button>
                      <button
                        data-tip={desktop ? "Copy theme as JSON" : "Export theme file"}
                        aria-label={`Export ${name}`}
                        onClick={() => void exportTheme(theme)}
                      >
                        <Upload />
                      </button>
                      <button
                        data-tip="Remove theme"
                        aria-label={`Remove ${name}`}
                        onClick={() => show({ kind: "remove", theme })}
                      >
                        <Trash2 />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <CssRow controller={controller} />
        {layer?.kind === "edit" && (
          <ThemeEditor
            initial={layer.draft}
            created={!layer.id}
            preview={controller.setPreview}
            close={close}
            save={(theme) => {
              if (layer.id) {
                const { id } = layer;
                const old = customThemes[id];
                const kept = !!theme.css && theme.css === old.css;
                const cssOn = kept && old.cssOn;
                write("device", {
                  customThemes: {
                    [id]: { ...theme, id, cssOn, collection: old.collection } as ThemeEntry,
                  },
                });
                if (theme.css && !kept && controller.activeTheme.id === id) controller.tryCss(id);
              } else save(theme);
              close();
            }}
          />
        )}
        {layer?.kind === "import" && (
          <ThemeImport
            custom={customThemes}
            addMany={addMany}
            preview={controller.setPreview}
            close={close}
            add={(theme, id) => {
              save(theme, id);
              close();
            }}
          />
        )}
        {layer?.kind === "remove" && (
          <ConfirmDialog
            close={close}
            dialog={{
              title: `Remove “${layer.theme.name}”?`,
              description: "Export it first if you want to bring it back later.",
              confirmLabel: "Remove theme",
              destructive: true,
              initialFocus: "cancel",
              onConfirm: () => remove(layer.theme),
            }}
          />
        )}
      </section>
    </>
  );
}
