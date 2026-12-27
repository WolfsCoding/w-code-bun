import { useRef, useState } from "react";
import { FileJson } from "@w-code/icons";
import { t } from "../i18n";
import { freeId, maxThemeName, slug, type CustomThemes, type Look } from "@w-code/themes";
import { maxThemeFile, parseTheme, type ImportedTheme } from "@w-code/themes/files";
import type { ThemeExtension } from "@w-code/themes/openVsx";
import { Modal } from "../ui/dialogs";
import { TextArea } from "../ui/TextField";
import { ThemeSearch, ThemeTry, useThemeSearch } from "./ThemeSearch";

export function ThemeImport({
  custom,
  preview,
  add,
  addMany,
  close,
}: {
  custom: CustomThemes;
  preview: (look: Look | null) => void;
  addMany: (themes: ImportedTheme[], selected?: ImportedTheme) => void;
  add: (theme: ImportedTheme, id?: string) => void;
  close: () => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState("");
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [dropping, setDropping] = useState(false);
  const [conflict, setConflict] = useState<ImportedTheme>();
  const search = useThemeSearch();
  const [tried, setTried] = useState<{
    extension: ThemeExtension;
    themes: ImportedTheme[];
    selected: ImportedTheme;
  }>();
  const held = (theme: ImportedTheme) => {
    const id = slug(theme.name);
    return Object.hasOwn(custom, id) ? custom[id] : undefined;
  };
  const existing = conflict && held(conflict);

  function edit(text: string) {
    setSource(text);
    setError("");
    setConflict(undefined);
  }
  async function readFiles(files: FileList | null) {
    if (!files?.length) return;
    const batch = Array.from(files);
    if (batch.length === 1) return read(batch[0]);
    edit("");
    try {
      const items = await Promise.all(
        batch.map(async (file) => {
          if (file.size > maxThemeFile) throw Error(t("Theme files can be at most 256 KB."));
          return parseTheme(await file.text(), file.name);
        }),
      );
      addMany(items);
    } catch (error) {
      setError(error instanceof Error ? t(error.message) : String(error));
    }
  }
  async function read(file?: File) {
    if (!file) return;
    edit("");
    setFileName(file.name);
    if (file.size > maxThemeFile) return setError(t("Theme files can be at most 256 KB."));
    try {
      setSource(await file.text());
    } catch {
      setError(t("Could not read that file. Paste its JSON instead."));
    }
  }
  function submit(theme: ImportedTheme) {
    if (held(theme)) setConflict(theme);
    else add(theme);
  }
  function submitFile() {
    try {
      submit(parseTheme(source, fileName));
    } catch (reason) {
      setError(reason instanceof Error ? t(reason.message) : String(reason));
    }
  }
  function keepBoth(theme: ImportedTheme) {
    const id = freeId(theme.name, custom);
    const suffix = " " + id.slice(id.lastIndexOf("-") + 1);
    add({ ...theme, name: theme.name.slice(0, maxThemeName - suffix.length) + suffix }, id);
  }
  const warning = existing && (
    <p role="alert">{t("You already have a theme called “{name}”.", { name: existing.name })}</p>
  );
  const choices = conflict && existing && (
    <>
      <button type="button" className="pref-action" onClick={() => keepBoth(conflict)}>
        {t("Keep both")}
      </button>
      {/* A light and a dark file with one name become the two halves of one theme. */}
      <button
        type="button"
        className="pref-action primary"
        onClick={() => add({ ...existing, ...conflict }, existing.id)}
      >
        {t("Update existing")}
      </button>
    </>
  );

  if (tried) {
    const back = () => {
      setConflict(undefined);
      setTried(undefined);
    };
    return (
      <ThemeTry
        {...tried}
        select={(selected) => {
          setConflict(undefined);
          setTried({ ...tried, selected });
        }}
        preview={preview}
        close={back}
      >
        {warning}
        <footer>
          <button type="button" className="pref-action" onClick={back}>
            {t("Back")}
          </button>
          {!conflict && tried.themes.length > 1 && (
            <button
              type="button"
              className="pref-action"
              onClick={() => {
                const collection = { id: tried.extension.id, name: tried.extension.name.slice(0, 200) };
                const variants = tried.themes.map((theme) => ({ ...theme, collection }));
                addMany(variants, variants[tried.themes.indexOf(tried.selected)]);
              }}
            >
              {t("Add all ({count})", { count: tried.themes.length })}
            </button>
          )}
          {choices || (
            <button type="button" className="pref-action primary" onClick={() => submit(tried.selected)}>
              {t("Add theme")}
            </button>
          )}
        </footer>
      </ThemeTry>
    );
  }
  return (
    <Modal label={t("Add a theme")} className="theme-import" close={close}>
      <h2>{t("Add a theme")}</h2>
      <ThemeSearch
        search={search}
        show={(extension, themes) => {
          edit("");
          setTried({ extension, themes, selected: themes[0] });
        }}
      />
      {!search.query.trim() && (
        <>
          <p>{t("Use a theme file from W Code, T3 Code or VS Code.")}</p>
          <div
            className="theme-drop"
            data-over={dropping || undefined}
            onDragOver={(e) => {
              e.preventDefault();
              setDropping(true);
            }}
            onDragLeave={() => setDropping(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDropping(false);
              void readFiles(e.dataTransfer.files);
            }}
          >
            <button type="button" className="pref-action" onClick={() => picker.current!.click()}>
              <FileJson />
              {t("Choose file…")}
            </button>
            <span>{t("or drop it here, or paste its JSON below")}</span>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              aria-label={t("Theme file")}
              accept=".json,.jsonc,application/json"
              onChange={(e) => {
                void readFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </div>
          <TextArea
            code
            aria-label={t("Theme JSON")}
            className="scroll"
            spellCheck={false}
            rows={10}
            placeholder={'{ "version": 1, "name": "Rosewood", … }'}
            value={source}
            onChange={(e) => edit(e.target.value)}
          />
          {error && <p role="alert">{error}</p>}
          {warning}
        </>
      )}
      <footer>
        <button type="button" className="pref-action" onClick={close}>
          {t("Cancel")}
        </button>
        {!search.query.trim() &&
          (choices || (
            <button
              type="button"
              className="pref-action primary"
              disabled={!source.trim()}
              onClick={submitFile}
            >
              {t("Add theme")}
            </button>
          ))}
      </footer>
    </Modal>
  );
}
