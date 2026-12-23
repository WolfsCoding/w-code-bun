import { useState } from "react";
import { flushSync } from "react-dom";
import { Copy, Moon, Paintbrush, PenLine, Plus, Sun, Trash2, Upload } from "lucide-react";
import {
  appearances,
  defaultTheme,
  freeId,
  library,
  modesOf,
  themeFor,
  type Appearance,
  type ThemeEntry,
} from "../../../packages/themes";
import { serializeTheme, type ImportedTheme } from "../../../packages/themes/files";
import { ConfirmDialog } from "../dialogs";
import type { SettingsController } from "../settings/preferences";
import { Circle, Wireframe } from "./Preview";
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
    const verb = Object.hasOwn(customThemes, theme.id) ? "updated" : "added";
    setStatus(
      `${theme.name} ${verb}. It is now your ${modes.length > 1 ? "light and dark" : modes[0]} theme.`,
    );
  }
  function save(imported: ImportedTheme, id = freeId(imported.name, customThemes)) {
    add({ ...imported, id } as ThemeEntry);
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
      setStatus("Could not copy the theme. " + String(error));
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
  const create = () => edit({ [appearance]: half(appearance) } as Pick<ThemeEntry, Appearance>, "");

  return (
    <>
      <section id="pref-mode" tabIndex={-1}>
        <div className="pref-heading">
          <h2>Color scheme</h2>
        </div>
        <div className="theme-modes" aria-label="Appearance mode" role="group">
          {(["system", "light", "dark"] as const).map((value) => (
            <button
              key={value}
              aria-pressed={mode === value}
              onClick={() => write("device", { mode: value })}
            >
              <Wireframe panes={value === "system" ? appearances.map(half) : [half(value)]} />
              {value[0].toUpperCase() + value.slice(1)}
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
                        aria-label={`Use ${name} ${value} mode`}
                        data-tip={`Use for ${value} mode only`}
                        aria-pressed={active}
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
                    data-tip={
                      modes.length > 1 ? "Use for both light and dark" : `Use for ${modes[0]} mode only`
                    }
                    onClick={() => write("device", assign(theme))}
                  >
                    <span className="clip">{name}</span>
                  </button>
                  <button
                    data-tip="Duplicate theme"
                    aria-label={"Duplicate " + name}
                    onClick={() => edit(theme, name + " copy")}
                  >
                    <Copy />
                  </button>
                  {custom && (
                    <>
                      <button
                        data-tip="Edit theme"
                        aria-label={"Edit " + name}
                        onClick={() => edit(theme, name, id)}
                      >
                        <PenLine />
                      </button>
                      <button
                        data-tip={desktop ? "Copy theme as JSON" : "Export theme file"}
                        aria-label={"Export " + name}
                        onClick={() => void exportTheme(theme)}
                      >
                        <Upload />
                      </button>
                      <button
                        data-tip="Remove theme"
                        aria-label={"Remove " + name}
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
                write("device", { customThemes: { [id]: { ...theme, id, cssOn } as ThemeEntry } });
                if (theme.css && !kept && controller.activeTheme.id === id) controller.tryCss(id);
              } else save(theme);
              close();
            }}
          />
        )}
        {layer?.kind === "import" && (
          <ThemeImport
            custom={customThemes}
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
