// Follows T3 Code's ProviderModelPicker and TraitsPicker as its settings show them: a button that
// opens the models of every provider, and the reasoning effort next to it.
import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, Search, Star, StarOutline } from "@w-code/icons";
import { accountName, refOf } from "@w-code/agents/accounts";
import { inOrder } from "@w-code/agents/ownModels";
import { cliProviders, providerNames } from "@w-code/agents/providers";
import { allowsProvider, isDecided } from "@w-code/policy";
import type { PreferencePatch, Preferences } from "@w-code/preferences";
import { useAccounts } from "../agents/accounts";
import { Logo } from "../chat/Controls";
import {
  FAVORITES,
  modelKey,
  modelName,
  modelsOf,
  pickerRows,
  threadModel,
  type Choice,
  type Live,
  type Tab,
} from "../chat/models";
import { loadModels, useLiveModels } from "../chat/useModels";
import { t } from "../i18n";
import { Held, usePolicy } from "../policy/Managed";
import { Popover } from "../ui/popover";
import { Select } from "../ui/Select";

type Chosen = Pick<Preferences, "defaultProvider" | "codexModel" | "claudeModel" | "effort">;
// The other agents run the model their own settings name.
const modelKeys = { codex: "codexModel", claude: "claudeModel" } as const;
const isKept = (provider: string): provider is keyof typeof modelKeys =>
  Object.hasOwn(modelKeys, provider);
const OLDER = "older";

const efforts = () =>
  [
    ["", t("Default effort")],
    ["low", t("Low")],
    ["medium", t("Medium")],
    ["high", t("High")],
  ] as const;

/** The model of new threads with these settings, in words. */
export function defaultModelName(chosen: Chosen, live: Live) {
  const { defaultProvider: provider } = chosen;
  if (provider === "last") return t("Last used");
  return isKept(provider)
    ? modelName({ provider, model: chosen[modelKeys[provider]] }, live)
    : providerNames[provider];
}

type PickerProps = {
  anchor: HTMLElement;
  chosen: Chosen;
  favorites: readonly string[];
  order: readonly string[];
  setFavorites: (keys: string[]) => void;
  pick: (choice: Choice) => void;
  close: () => void;
};
function Picker({ anchor, chosen, order, pick, close, ...props }: PickerProps) {
  const id = useId();
  const policy = usePolicy();
  const live = useLiveModels();
  const accounts = useAccounts().filter(
    ({ id, provider, enabled }) =>
      id === provider && enabled && cliProviders.includes(provider) && allowsProvider(policy, provider),
  );
  useEffect(() => {
    for (const { ready, provider } of accounts) if (ready && isKept(provider)) loadModels({ provider });
  }, []);
  const favorites = new Set(props.favorites);
  const all = accounts.flatMap(({ provider, ready }): Choice[] => {
    if (!ready) return [];
    if (!isKept(provider)) return [{ id: "", name: providerNames[provider], provider }];
    return inOrder(modelsOf(live, { provider }), { provider }, order)
      .filter((model) => !model.hidden)
      .map((model) => ({ ...model, provider }));
  });
  const keyOf = (choice: Choice) => modelKey(choice, choice.id);
  const { defaultProvider } = chosen;
  const active =
    defaultProvider === "last"
      ? undefined
      : modelKey(
          { provider: defaultProvider },
          isKept(defaultProvider)
            ? threadModel({ provider: defaultProvider, model: chosen[modelKeys[defaultProvider]] }, live)
                .id
            : "",
        );
  const [tab, setTab] = useState<Tab>(() =>
    all.some((choice) => favorites.has(keyOf(choice))) || !accounts.length
      ? FAVORITES
      : defaultProvider === "last"
        ? accounts[0].id
        : defaultProvider,
  );
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [highlighted, highlight] = useState<string>();
  const searching = !!query.trim();
  const { models, older } = pickerRows({ all, tab, query, favorites, expanded });
  const keys = [...models.map(keyOf), ...(older ? [OLDER] : [])];
  const current = highlighted !== undefined && keys.includes(highlighted) ? highlighted : keys[0];
  function choose(key: string | undefined) {
    if (key === OLDER && older) {
      const next = new Set(expanded);
      if (!next.delete(older.account)) next.add(older.account);
      return setExpanded(next);
    }
    const choice = models.find((item) => keyOf(item) === key);
    if (!choice) return;
    pick(choice);
    close();
  }
  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") choose(current);
    else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && keys.length) {
      const step = e.key === "ArrowDown" ? 1 : -1;
      const next = keys[(keys.indexOf(current) + step + keys.length) % keys.length];
      highlight(next);
      document.getElementById(id + next)?.scrollIntoView({ block: "nearest" });
    } else return;
    e.preventDefault();
  }
  return (
    <Popover
      {...{ anchor }}
      align="end"
      label={t("Choose model")}
      className="chat-models pj-models"
      initialFocus="none"
      onClose={close}
    >
      <div className="chat-model-main">
        {!searching && (
          <div className="chat-model-rail" role="toolbar" aria-label={t("Providers")}>
            <button
              data-tip
              aria-label={t("Favorites")}
              aria-pressed={tab === FAVORITES}
              onClick={() => setTab(FAVORITES)}
            >
              <Star />
            </button>
            <hr />
            {accounts.map((account) => {
              const name = accountName(account);
              return (
                <button
                  key={account.id}
                  data-tip
                  aria-label={
                    account.ready ? name : t("{agent}: Not ready. CLI not found.", { agent: name })
                  }
                  aria-pressed={tab === account.id}
                  aria-disabled={!account.ready || undefined}
                  onClick={() => account.ready && setTab(account.id)}
                >
                  <Logo id={account.provider} />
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
                autoFocus
                role="combobox"
                aria-expanded="true"
                aria-controls={id}
                aria-activedescendant={current === undefined ? undefined : id + current}
                aria-label={t("Search models...")}
                placeholder={t("Search models...")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onKeyDown}
              />
            </div>
          </label>
          <div id={id} className="chat-model-rows scroll" role="listbox" aria-label={t("Models")}>
            {models.map((choice) => {
              const key = keyOf(choice);
              const favorite = favorites.has(key);
              return (
                <div
                  key={key}
                  id={id + key}
                  role="option"
                  aria-selected={key === active}
                  className={key === current ? "highlight" : undefined}
                  onPointerMove={() => key !== current && highlight(key)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(key)}
                >
                  <Logo id={choice.provider} />
                  <span className="chat-model-name">
                    <span className="clip">{choice.name}</span>
                    {key === active && <Check aria-hidden="true" />}
                  </span>
                  {isKept(choice.provider) && (
                    <button
                      data-tip
                      className={
                        "chat-model-star" + (favorite && (searching || tab !== FAVORITES) ? " on" : "")
                      }
                      aria-label={favorite ? t("Remove from favorites") : t("Add to favorites")}
                      onClick={(e) => {
                        e.stopPropagation();
                        props.setFavorites(
                          favorite
                            ? props.favorites.filter((saved) => saved !== key)
                            : [...props.favorites, key],
                        );
                      }}
                    >
                      {favorite ? <Star /> : <StarOutline />}
                    </button>
                  )}
                </div>
              );
            })}
            {older && (
              <div
                id={id + OLDER}
                role="option"
                aria-selected={false}
                className={"chat-model-older" + (current === OLDER ? " highlight" : "")}
                onPointerMove={() => current !== OLDER && highlight(OLDER)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(OLDER)}
              >
                {older.expanded ? t("Show less") : t("Show more")}
              </div>
            )}
          </div>
          {!keys.length && (
            <p className="chat-model-empty">
              {tab === FAVORITES && !searching ? t("No favorites yet") : t("No models found")}
            </p>
          )}
        </div>
      </div>
    </Popover>
  );
}

type Props = {
  prefs: Preferences;
  /** The checkouts of the project have different models. */
  mixed: boolean;
  update: (patch: PreferencePatch) => void;
  setFavorites: (keys: string[]) => void;
};
export function DefaultModel({ prefs, mixed, update, setFavorites }: Props) {
  const policy = usePolicy();
  const live = useLiveModels();
  const [anchor, open] = useState<HTMLElement | null>(null);
  const { defaultProvider: provider } = prefs;
  const kept = isKept(provider) ? provider : undefined;
  useEffect(() => {
    if (kept) loadModels({ provider: kept });
  }, [kept]);
  const name = mixed ? t("Mixed") : defaultModelName(prefs, live);
  return (
    <div className="pj-model">
      <Held when={isDecided(policy, "defaultProvider")}>
        <button
          type="button"
          className="pref-action"
          aria-label={t("Default model: {name}", { name })}
          aria-haspopup="dialog"
          aria-expanded={!!anchor}
          onClick={(e) => open(anchor ? null : e.currentTarget)}
        >
          {!mixed && provider !== "last" && <Logo id={provider} />}
          <span className="clip">{name}</span>
          <ChevronDown />
        </button>
      </Held>
      {!mixed && (
        <Held when={isDecided(policy, "effort")}>
          <Select
            label={t("Reasoning effort")}
            value={prefs.effort}
            options={efforts()}
            onChange={(effort) => update({ effort })}
          />
        </Held>
      )}
      {anchor && (
        <Picker
          anchor={anchor}
          chosen={prefs}
          favorites={prefs.favoriteModels}
          order={prefs.modelOrder}
          setFavorites={setFavorites}
          pick={({ provider, id }) =>
            update({
              defaultProvider: provider as Preferences["defaultProvider"],
              ...(isKept(provider) && { [modelKeys[provider]]: id }),
            })
          }
          close={() => open(null)}
        />
      )}
    </div>
  );
}
