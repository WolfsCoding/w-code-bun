// The search follows T3 Code apps/web/src/components/settings/ThemeSearchSection.tsx.
import { useEffect, useState, type ReactNode } from "react";
import { ExternalLink, Palette, Search } from "lucide-react";
import { modesOf, paletteLook, type Look, type ThemeEntry } from "../../../packages/themes";
import type { ImportedTheme } from "../../../packages/themes/files";
import type { ThemeExtension, ThemeSort } from "../../../packages/themes/openVsx";
import { call } from "../app/api";
import { counted, formatLocale, t } from "../i18n";
import { Modal } from "../ui/dialogs";
import { Select } from "../ui/Select";
import { Circle } from "./Preview";

const suggested = ["Dracula", "Catppuccin", "Nord", "Tokyo Night"];
const message = (error: unknown) => (error instanceof Error ? t(error.message) : String(error));

/** Searches while the user types. It lives above the results, so they are there after a preview. */
export function useThemeSearch() {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ThemeSort>("downloadCount");
  const [results, setResults] = useState<ThemeExtension[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const wanted = query.trim();
  useEffect(() => {
    setError("");
    setBusy(!!wanted);
    if (!wanted) return setResults(undefined);
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const found = await call("searchThemes", wanted, sort);
        if (live) setResults(found);
      } catch (reason) {
        if (!live) return;
        setResults(undefined);
        setError(message(reason));
      }
      if (live) setBusy(false);
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [wanted, sort]);
  return { query, setQuery, sort, setSort, results, error, setError, busy };
}

function Icon({ url }: { url?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="theme-found-icon">
      {url && !failed ? (
        <img
          alt=""
          src={url}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <Palette />
      )}
    </span>
  );
}

export function ThemeSearch({
  search,
  show,
}: {
  search: ReturnType<typeof useThemeSearch>;
  /** Gets the themes of an extension once they are downloaded. */
  show: (extension: ThemeExtension, themes: ImportedTheme[]) => void;
}) {
  const { query, setQuery, sort, setSort, results, error, setError, busy } = search;
  const [loading, setLoading] = useState("");
  const compact = new Intl.NumberFormat(formatLocale(), { notation: "compact" });
  async function load(extension: ThemeExtension) {
    setError("");
    setLoading(extension.id);
    try {
      show(extension, await call("extensionThemes", extension.id, extension.version));
    } catch (reason) {
      setError(message(reason));
    }
    setLoading("");
  }
  return (
    <>
      <label className="theme-search">
        <Search />
        <input
          aria-label={t("Search themes on Open VSX")}
          placeholder={t("Search themes on Open VSX")}
          spellCheck={false}
          maxLength={200}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || !query || e.nativeEvent.isComposing) return;
            e.preventDefault();
            e.stopPropagation();
            setQuery("");
          }}
        />
      </label>
      <div className="theme-search-bar">
        {suggested.map((name) => (
          <button key={name} type="button" onClick={() => setQuery(name)}>
            {name}
          </button>
        ))}
        {!!results?.length && (
          <Select
            label={t("Sort themes")}
            value={sort}
            onChange={setSort}
            options={[
              ["downloadCount", t("Most downloaded")],
              ["rating", t("Best rated")],
              ["timestamp", t("Newest")],
              ["relevance", t("Most relevant")],
            ]}
          />
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {query.trim() && !error && (
        <p role="status" className={results?.length ? "theme-search-count" : "theme-search-note"}>
          {busy
            ? t("Searching…")
            : results?.length
              ? counted(results.length, "{count} result", "{count} results")
              : t("No open-source themes found. Try a broader search.")}
        </p>
      )}
      {!!results?.length && (
        <ul className="theme-found" aria-busy={busy}>
          {results.map((item) => (
            <li key={item.id}>
              <Icon key={item.icon} url={item.icon} />
              <div>
                <h3>{item.name}</h3>
                <p>
                  {item.publisher} ·{" "}
                  {counted(item.downloads, "{count} download", "{count} downloads", {
                    count: compact.format(item.downloads),
                  })}
                </p>
                {item.description && <p className="theme-found-text">{item.description}</p>}
              </div>
              {item.source && (
                <a
                  href={item.source}
                  target="_blank"
                  rel="noreferrer"
                  data-tip={t("View source")}
                  aria-label={t("View source of {name}", { name: item.name })}
                >
                  <ExternalLink />
                </a>
              )}
              <button
                type="button"
                className="pref-action"
                aria-label={t("Preview {name}", { name: item.name })}
                disabled={!!loading}
                onClick={() => void load(item)}
              >
                {loading === item.id ? t("Loading…") : t("Preview")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Paints the workbench with one theme of an extension at a time, before any of them is added. */
export function ThemeTry({
  extension,
  themes,
  selected,
  select,
  preview,
  close,
  children,
}: {
  extension: ThemeExtension;
  themes: ImportedTheme[];
  selected: ImportedTheme;
  select: (theme: ImportedTheme) => void;
  preview: (look: Look | null) => void;
  close: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const [mode] = modesOf(selected as ThemeEntry);
    preview(paletteLook(selected[mode]!));
  }, [selected]);
  useEffect(() => () => preview(null), []);
  return (
    <Modal label={extension.name} className="theme-editor theme-try" dismissable={false} close={close}>
      <form>
        <header>
          <h2 className="clip">{extension.name}</h2>
          <p className="clip">{t("By {publisher}", { publisher: extension.publisher })}</p>
        </header>
        <div className="theme-variants scroll">
          {themes.map((theme, index) => {
            const [mode] = modesOf(theme as ThemeEntry);
            return (
              <button
                key={index}
                type="button"
                aria-pressed={theme === selected}
                data-initial-focus={theme === selected || undefined}
                onClick={() => select(theme)}
              >
                <Circle palette={theme[mode]!} mode={mode} />
                <span className="clip fill">{theme.name}</span>
                <small>{mode === "light" ? t("Light") : t("Dark")}</small>
              </button>
            );
          })}
        </div>
        {children}
      </form>
    </Modal>
  );
}
