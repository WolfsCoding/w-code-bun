import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronUp, Search, Star } from "lucide-react";
import type { Info, Provider, Thread } from "../../../packages/protocol";
import { Logo, Permissions } from "./Controls";
import {
  effortLabel,
  effortsOf,
  modelKey,
  modelName,
  modelsOf,
  names,
  pickerRows,
  providers,
  threadEffort,
  threadModel,
  type Choice,
  type Tab,
} from "./models";
import { permissionOptions } from "./permissions";
import { loadModels, useLiveModels } from "./useModels";
import type { ModelPick } from "../threads/severalModels";

const OLDER = "older";
const plain = (e: KeyboardEvent) => !e.altKey && !e.ctrlKey && !e.metaKey;

/**
 * T3 Code's docked ProviderModelPicker: a provider rail, the models of the open tab, the
 * selected model's reasoning levels beside them, and permissions in the footer. It stays open
 * after a pick, until Escape or a press outside.
 */
export function ModelPicker(props: {
  t: Thread;
  patch: (change: Partial<Thread>) => void;
  close: () => void;
  info: Pick<Info, "providers">;
  favorites: readonly string[];
  setFavorites: (keys: string[]) => void;
  /** The models a new thread's message goes to when there is more than one. */
  several: readonly ModelPick[];
  /** Absent where the message can only go to one. */
  setSeveral?: (picks: ModelPick[]) => void;
}) {
  const { t, patch, info } = props;
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const permissionTrigger = useRef<HTMLButtonElement>(null);
  const live = useLiveModels();
  useEffect(() => {
    for (const provider of providers) if (info.providers[provider]) loadModels(provider);
  }, []);
  const favorites = new Set(props.favorites);
  const all = providers.flatMap((provider): Choice[] =>
    info.providers[provider] ? modelsOf(live, provider).map((model) => ({ ...model, provider })) : [],
  );
  const keyOf = (choice: Choice) => modelKey(choice.provider, choice.id);
  const active = threadModel(t, live);
  const activeKey = active.id ? modelKey(t.provider, active.id) : undefined;
  const picks = props.several.length
    ? props.several
    : active.id
      ? [{ provider: t.provider, model: active.id }]
      : [];
  const picked = picks.map((pick) => modelKey(pick.provider, pick.model));
  const [tab, setTab] = useState<Tab>(() =>
    all.some((choice) => favorites.has(keyOf(choice))) ? "favorites" : t.provider,
  );
  const [query, setQuery] = useState("");
  // The thread's own older model shows without a click.
  const [expanded, setExpanded] = useState<ReadonlySet<Provider>>(
    () => new Set(active.model?.legacy && !favorites.has(activeKey!) ? [t.provider] : []),
  );
  const [highlighted, highlight] = useState<string>();
  const [permissions, showPermissions] = useState(false);

  const searching = !!query.trim();
  const { models, older } = pickerRows({ all, tab, query, favorites, expanded });
  const keys = [...models.map(keyOf), ...(older ? [OLDER] : [])];
  const current = highlighted !== undefined && keys.includes(highlighted) ? highlighted : keys[0];
  const levels = effortsOf(active.model);
  const effort = threadEffort(active.model, t.effort);
  const effortShown = levels.some((level) => level.id === effort);
  const permission = permissionOptions(t.provider).find((option) => option.mode === t.access)!;

  useLayoutEffect(() => {
    // Above the trigger, right edges aligned. A short window slides it over the composer.
    function position() {
      const node = root.current!;
      const anchor = node.parentElement!.querySelector("button.model")!.getBoundingClientRect();
      node.style.left = Math.max(8, Math.min(innerWidth - 8, anchor.right) - node.offsetWidth) + "px";
      node.style.top = Math.max(8, anchor.top - 4 - node.offsetHeight) + "px";
    }
    position();
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, []);

  function focusEffort() {
    const column = root.current?.querySelector(".chat-model-effort");
    (
      column?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ??
      column?.querySelector<HTMLElement>('[role="radio"]')
    )?.focus({ preventScroll: true });
  }
  /** With Shift a model joins the others or leaves them. */
  function choose(choice: Choice, shift = false) {
    if (shift && props.setSeveral) {
      const key = keyOf(choice);
      const next = picked.includes(key)
        ? picks.filter((_, i) => picked[i] !== key)
        : [...picks, { provider: choice.provider, model: choice.id }];
      if (next.length > 1) return props.setSeveral(next);
      const last = next[0] && modelKey(next[0].provider, next[0].model);
      choice = all.find((item) => keyOf(item) === last) ?? choice;
    }
    props.setSeveral?.([]);
    patch({
      provider: choice.provider,
      model: choice.id,
      // A provider session belongs to the provider that started it.
      ...(choice.provider !== t.provider && { sessionId: undefined }),
      ...(t.effort &&
        !effortsOf(choice).some((level) => level.id === t.effort) && { effort: undefined }),
    });
    // The column renders the new model's levels on commit.
    requestAnimationFrame(focusEffort);
  }
  function activate(key: string | undefined, shift = false) {
    if (key === OLDER && older) {
      const next = new Set(expanded);
      if (!next.delete(older.provider)) next.add(older.provider);
      setExpanded(next);
    }
    const choice = models.find((item) => keyOf(item) === key);
    if (choice) choose(choice, shift);
  }
  function selectTab(next: Tab) {
    setTab(next);
    // Focusing the search on touch raises the on-screen keyboard on every provider tap.
    if (!matchMedia("(pointer: coarse)").matches) search.current?.focus({ preventScroll: true });
  }
  function toggleFavorite(key: string) {
    props.setFavorites(
      favorites.has(key) ? props.favorites.filter((saved) => saved !== key) : [...props.favorites, key],
    );
  }
  function hidePermissions() {
    showPermissions(false);
    permissionTrigger.current?.focus();
  }
  function searchKeys(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || !plain(e)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!keys.length) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      const next = keys[(keys.indexOf(current) + step + keys.length) % keys.length];
      highlight(next);
      document.getElementById(id + next)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      activate(current, e.shiftKey);
    } else if (
      !searching &&
      ((e.key === "ArrowLeft" && !e.shiftKey && !query) || (e.key === "Tab" && e.shiftKey))
    ) {
      e.preventDefault();
      root.current?.querySelector<HTMLElement>('.chat-model-rail [aria-pressed="true"]')?.focus();
    } else if (
      e.key === "ArrowRight" &&
      !e.shiftKey &&
      e.currentTarget.selectionStart === query.length
    ) {
      e.preventDefault();
      // The column shows the selected model's levels, so a highlighted model is picked first.
      const choice = models.find((item) => keyOf(item) === current);
      if (choice && current !== activeKey) choose(choice);
      else focusEffort();
    }
  }
  function railKeys(e: KeyboardEvent<HTMLDivElement>) {
    if (!plain(e) || e.shiftKey) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      search.current?.focus({ preventScroll: true });
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const buttons = [...e.currentTarget.querySelectorAll("button")];
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      buttons[(at + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
    }
  }
  // Up and Down move between levels, and a typed letter finds one by its label.
  function effortKeys(e: KeyboardEvent<HTMLDivElement>) {
    if (!plain(e)) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      search.current?.focus({ preventScroll: true });
      return;
    }
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const letter = e.key.length === 1 && e.key.trim() ? e.key.toLowerCase() : undefined;
    const next =
      e.key === "ArrowDown" || e.key === "ArrowUp"
        ? rows[Math.min(rows.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)))]
        : letter &&
          [...rows.slice(at + 1), ...rows.slice(0, at + 1)].find((row) =>
            row.textContent?.toLowerCase().startsWith(letter),
          );
    if (!next) return;
    e.preventDefault();
    next.focus();
    next.scrollIntoView({ block: "nearest" });
  }

  return (
    <div
      ref={root}
      className="chat-models popup"
      role="dialog"
      aria-label="Choose model"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !permissions) return;
        // Escape closes the permissions menu first; the picker's turn comes after.
        e.stopPropagation();
        hidePermissions();
      }}
    >
      <div className="chat-model-main">
        {!searching && (
          <div
            className="chat-model-rail"
            role="toolbar"
            aria-label="Providers"
            aria-orientation="vertical"
            onKeyDown={railKeys}
          >
            <i
              className="chat-model-indicator"
              style={{ top: tab === "favorites" ? 12 : 57 + 40 * providers.indexOf(tab) }}
            />
            <button
              data-tip
              aria-label="Favorites"
              aria-pressed={tab === "favorites"}
              tabIndex={tab === "favorites" ? 0 : -1}
              onClick={() => selectTab("favorites")}
            >
              <Star fill="currentColor" aria-hidden="true" />
            </button>
            <hr />
            {providers.map((provider) => {
              const missing = !info.providers[provider];
              return (
                <button
                  key={provider}
                  data-tip
                  aria-label={
                    missing ? names[provider] + ": Not ready. CLI not found." : names[provider]
                  }
                  aria-pressed={tab === provider}
                  // A disabled button shows no tooltip, so this one only ignores the press.
                  aria-disabled={missing || undefined}
                  tabIndex={tab === provider ? 0 : -1}
                  onClick={() => !missing && selectTab(provider)}
                >
                  <Logo id={provider} />
                </button>
              );
            })}
          </div>
        )}
        <div className="chat-model-list">
          <label className="chat-model-search">
            <div>
              <Search aria-hidden="true" />
              <input
                ref={search}
                autoFocus
                role="combobox"
                aria-expanded="true"
                aria-controls={id}
                aria-activedescendant={current === undefined ? undefined : id + current}
                aria-label="Search models..."
                placeholder="Search models..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={searchKeys}
              />
            </div>
          </label>
          <div
            id={id}
            className="chat-model-rows scroll"
            role="listbox"
            aria-label="Models"
            aria-multiselectable={!!props.setSeveral}
          >
            {models.map((choice) => {
              const key = keyOf(choice);
              const favorite = favorites.has(key);
              return (
                <div
                  key={key}
                  id={id + key}
                  role="option"
                  aria-selected={picked.includes(key)}
                  className={key === current ? "highlight" : undefined}
                  onPointerMove={() => key !== current && highlight(key)}
                  // Focus stays in the search, which names the highlighted row.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => choose(choice, e.shiftKey)}
                >
                  <Logo id={choice.provider} />
                  <span className="chat-model-name">
                    <span className="clip">{choice.name}</span>
                    {picked.includes(key) && <Check aria-hidden="true" />}
                  </span>
                  <button
                    data-tip
                    // In Favorites every row is starred, so the star shows only on hover.
                    className={
                      "chat-model-star" + (favorite && (searching || tab !== "favorites") ? " on" : "")
                    }
                    aria-label={favorite ? "Remove from favorites" : "Add to favorites"}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFavorite(key);
                    }}
                    onKeyDown={(e) => e.key !== "Escape" && e.stopPropagation()}
                  >
                    <Star fill={favorite ? "currentColor" : "none"} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
            {older && (
              <div
                id={id + OLDER}
                role="option"
                aria-selected={false}
                aria-expanded={older.expanded}
                className={"chat-model-older" + (current === OLDER ? " highlight" : "")}
                onPointerMove={() => current !== OLDER && highlight(OLDER)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => activate(OLDER)}
              >
                {older.expanded ? "Show less" : "Show more"}
              </div>
            )}
          </div>
          {!keys.length && (
            <p className="chat-model-empty">
              {tab === "favorites" && !searching ? "No favorites yet" : "No models found"}
            </p>
          )}
        </div>
        <div className="chat-model-effort" onKeyDown={effortKeys}>
          <div className="chat-model-effort-head">
            <div>
              <span>{levels.length ? "Reasoning" : "Effort"}</span>
              <small className="clip">{modelName(t, live)}</small>
            </div>
          </div>
          <div className="chat-model-levels scroll" role="radiogroup" aria-label="Reasoning">
            {levels.map((level, i) => (
              <button
                key={level.id}
                role="radio"
                aria-checked={level.id === effort}
                // The column's one tab stop: the selected level, else the first.
                tabIndex={(effortShown ? level.id === effort : i === 0) ? 0 : -1}
                data-tip={level.description}
                onClick={() => patch({ effort: level.id })}
              >
                <span className="clip fill">{effortLabel(level.id)}</span>
                {level.id === effort && <Check aria-hidden="true" />}
              </button>
            ))}
            {!levels.length && <p>No effort levels</p>}
          </div>
        </div>
      </div>
      <div className="chat-model-footer">
        <button
          ref={permissionTrigger}
          aria-label={"Permissions: " + permission.label}
          aria-haspopup="menu"
          aria-expanded={permissions}
          onClick={() => showPermissions(!permissions)}
        >
          <permission.icon aria-hidden="true" />
          {permission.label}
          <ChevronUp aria-hidden="true" />
        </button>
        {permissions && (
          <>
            <div className="scrim" onClick={hidePermissions} />
            <Permissions t={t} patch={patch} close={hidePermissions} />
          </>
        )}
      </div>
    </div>
  );
}
