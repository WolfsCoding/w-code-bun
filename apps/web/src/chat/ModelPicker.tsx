import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronUp, Plus, Search, Star, StarOutline } from "@w-code/icons";
import { accountId, accountName, refOf } from "@w-code/agents/accounts";
import { findModel, optionsFor } from "@w-code/agents/modelOptions";
import { inOrder } from "@w-code/agents/ownModels";
import { heldAccess } from "@w-code/agents/providers";
import { allowsProvider } from "@w-code/policy";
import type { Thread } from "@w-code/contracts";
import { AccountInitial } from "../agents/AccountInitial";
import { useProjectAccounts } from "../agents/accounts";
import { notAllowed, usePolicy } from "../policy/Managed";
import { AgentOptions } from "./AgentOptions";
import { Logo, Permissions } from "./Controls";
import {
  effortLabel,
  effortsOf,
  FAVORITES,
  modelKey,
  modelName,
  modelsOf,
  pickerRows,
  threadEffort,
  threadModel,
  type Choice,
  type Tab,
} from "./models";
import { SpeedControl, UltracodeControl, WindowControl } from "./ModelTraits";
import { permissionOptions } from "./permissions";
import { useCtrlHeld } from "./stopping";
import { switchTo } from "./switches";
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
  favorites: readonly string[];
  /** The keys of the models the user moved in Settings. */
  order: readonly string[];
  setFavorites: (keys: string[]) => void;
  /** The models a new thread's message goes to when there is more than one. */
  several: readonly ModelPick[];
  /** Absent where the message can only go to one. */
  setSeveral?: (picks: ModelPick[]) => void;
  /** Starts at the reasoning levels, not in the search. */
  atEffort?: boolean;
  addProvider?: () => void;
}) {
  const { t, patch } = props;
  const policy = usePolicy();
  // An account that is off is only listed while a thread still uses it.
  const accounts = useProjectAccounts().filter((account) => account.enabled || account.id === accountId(t));
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const permissionTrigger = useRef<HTMLButtonElement>(null);
  const live = useLiveModels();
  useEffect(() => {
    for (const account of accounts) if (account.ready) loadModels(refOf(account));
  }, []);
  const favorites = new Set(props.favorites);
  const all = accounts.flatMap((account): Choice[] => {
    if (!account.ready) return [];
    const ref = refOf(account);
    const several = accounts.some(
      ({ id, provider }) => provider === account.provider && id !== account.id,
    );
    const source = several ? { source: accountName(account) } : {};
    const models = inOrder(modelsOf(live, ref), ref, props.order).filter((model) => !model.hidden);
    return models.map((model) => ({ ...model, ...ref, ...source }));
  });
  const keyOf = (choice: Choice) => modelKey(choice, choice.id);
  const active = threadModel(t, live);
  // The ID of a run can name the other window of the listed model.
  const pickKey = (pick: ModelPick) =>
    modelKey(pick, findModel(modelsOf(live, pick), pick.model)?.id ?? pick.model);
  const activeKey = active.id ? pickKey({ ...t, model: active.id }) : undefined;
  const picks = props.several.length
    ? props.several
    : active.id
      ? [{ provider: t.provider, account: t.account, model: active.id }]
      : [];
  const picked = picks.map(pickKey);
  const [tab, setTab] = useState<Tab>(() =>
    all.some((choice) => favorites.has(keyOf(choice))) ? FAVORITES : accountId(t),
  );
  const [query, setQuery] = useState("");
  // The thread's own older model shows without a click.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(active.model?.legacy && !favorites.has(activeKey!) ? [accountId(t)] : []),
  );
  const [highlighted, highlight] = useState<string>();
  const [permissions, showPermissions] = useState(false);
  const ctrl = useCtrlHeld(true);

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
    const column = root.current?.querySelector(".chat-model-levels");
    (
      column?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ??
      column?.querySelector<HTMLElement>('[role="radio"]')
    )?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (props.atEffort) focusEffort();
  }, []);
  /** Ctrl+1 to Ctrl+9 pick a listed model, Ctrl+Shift+Up and Down go to the next provider. */
  function pickerKeys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || !(e.ctrlKey || e.metaKey)) return;
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    const number = /^Digit([1-9])$/.exec(e.code)?.[1];
    if (e.shiftKey ? !by : !number) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (!e.shiftKey) {
      const choice = models[Number(number) - 1];
      if (choice) choose(choice);
      return;
    }
    const tabs: Tab[] = [FAVORITES, ...accounts.filter(({ ready }) => ready).map(({ id }) => id)];
    setQuery("");
    selectTab(tabs[(tabs.indexOf(tab) + by + tabs.length) % tabs.length]);
  }
  /** With Shift a model joins the others or leaves them. */
  function choose(choice: Choice, shift = false) {
    if (shift && props.setSeveral) {
      const key = keyOf(choice);
      const next = picked.includes(key)
        ? picks.filter((_, i) => picked[i] !== key)
        : [...picks, { provider: choice.provider, account: choice.account, model: choice.id }];
      if (next.length > 1) return props.setSeveral(next);
      const last = next[0] && pickKey(next[0]);
      choice = all.find((item) => keyOf(item) === last) ?? choice;
    }
    // Another press on the thread's model keeps its window.
    if (keyOf(choice) === activeKey) choice = { ...choice, id: active.id };
    props.setSeveral?.([]);
    patch({
      provider: choice.provider,
      account: choice.account,
      model: choice.id,
      access: heldAccess(choice.provider, t.access),
      ...switchTo(t, choice),
      ...(accountId(choice) !== accountId(t) && t.agentOptions && { agentOptions: undefined }),
      ...(t.effort &&
        !effortsOf(choice).some((level) => level.id === t.effort) && { effort: undefined }),
      // Without this a faster and dearer speed would come back with a later model.
      ...((t.speed || t.ultracode) && optionsFor(choice, t)),
    });
    // The column renders the new model's levels on commit.
    requestAnimationFrame(focusEffort);
  }
  function activate(key: string | undefined, shift = false) {
    if (key === OLDER && older) {
      const next = new Set(expanded);
      if (!next.delete(older.account)) next.add(older.account);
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
        pickerKeys(e);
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
              style={{
                top: tab === FAVORITES ? 12 : 57 + 40 * accounts.findIndex(({ id }) => id === tab),
              }}
            />
            <button
              data-tip
              aria-label="Favorites"
              aria-pressed={tab === FAVORITES}
              tabIndex={tab === FAVORITES ? 0 : -1}
              onClick={() => selectTab(FAVORITES)}
            >
              <Star />
            </button>
            <hr />
            {accounts.map((account) => {
              const { id, provider, enabled, ready } = account;
              const name = accountName(account);
              const missing = !allowsProvider(policy, provider)
                ? notAllowed(policy!)
                : enabled
                  ? "Not ready. CLI not found."
                  : "Turned off in Settings.";
              return (
                <button
                  key={id}
                  data-tip
                  aria-label={ready ? name : name + ": " + missing}
                  aria-pressed={tab === id}
                  // A disabled button shows no tooltip, so this one only ignores the press.
                  aria-disabled={!ready || undefined}
                  tabIndex={tab === id ? 0 : -1}
                  onClick={() => ready && selectTab(id)}
                >
                  <Logo id={provider} />
                  <AccountInitial account={account} />
                </button>
              );
            })}
            {props.addProvider && (
              <button data-tip aria-label="Add provider" tabIndex={-1} onClick={props.addProvider}>
                <Plus />
              </button>
            )}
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
            {models.map((choice, i) => {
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
                    {choice.source && (searching || tab === FAVORITES) && (
                      <small className="clip">{choice.source}</small>
                    )}
                    {picked.includes(key) && <Check aria-hidden="true" />}
                  </span>
                  {ctrl && i < 9 && <kbd aria-hidden="true">{i + 1}</kbd>}
                  <button
                    data-tip
                    // In Favorites every row is starred, so the star shows only on hover.
                    className={
                      "chat-model-star" + (favorite && (searching || tab !== FAVORITES) ? " on" : "")
                    }
                    aria-label={favorite ? "Remove from favorites" : "Add to favorites"}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFavorite(key);
                    }}
                    onKeyDown={(e) => e.key !== "Escape" && e.stopPropagation()}
                  >
                    {favorite ? <Star /> : <StarOutline />}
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
              {tab === FAVORITES && !searching ? "No favorites yet" : "No models found"}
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
                {level.id === effort ? (
                  <Check aria-hidden="true" />
                ) : (
                  level.id === active.model?.effort && <small>Default</small>
                )}
              </button>
            ))}
            {!levels.length && <p>No effort levels</p>}
          </div>
          <WindowControl id={active.id} patch={patch} />
          <AgentOptions t={t} model={active.model} patch={patch} />
        </div>
      </div>
      <div className="chat-model-footer">
        <SpeedControl t={t} model={active.model} patch={patch} />
        <UltracodeControl t={t} model={active.model} patch={patch} />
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
