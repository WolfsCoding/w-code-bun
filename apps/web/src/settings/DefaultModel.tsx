// Follows T3 Code's ProviderModelPicker and TraitsPicker as its settings show them: a button that
// opens the models of every provider, and the reasoning effort next to it.
import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, Search, Star, StarOutline } from "@w-code/icons";
import { accountName, refOf, type AccountRef } from "@w-code/agents/accounts";
import { inOrder } from "@w-code/agents/ownModels";
import { cliProviders, providerNames } from "@w-code/agents/providers";
import { allowsProvider, isDecided } from "@w-code/policy";
import {
  automaticAccount,
  defaultModel,
  isTextApi,
  textModels,
  type PreferencePatch,
  type Preferences,
} from "@w-code/preferences";
import type { TextApi } from "@w-code/contracts";
import { call } from "../app/api";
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

export const defaultModelKeys = [
  "defaultProvider",
  "defaultAccount",
  "codexModel",
  "claudeModel",
  "effort",
] as const;
type Chosen = Pick<Preferences, (typeof defaultModelKeys)[number]>;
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
    ? modelName(
        { provider, account: chosen.defaultAccount || undefined, model: chosen[modelKeys[provider]] },
        live,
      )
    : providerNames[provider];
}

type PickerProps = {
  anchor: HTMLElement;
  selection?: AccountRef & { model: string };
  generators?: TextApi[];
  overrides?: Preferences["providerOverrides"];
  pickApi: (api: TextApi) => void;
  favorites: readonly string[];
  order: readonly string[];
  setFavorites: (keys: string[]) => void;
  pick: (choice: Choice) => void;
  close: () => void;
};
export function Picker({
  anchor,
  selection,
  generators,
  overrides = {},
  pickApi,
  order,
  pick,
  close,
  ...props
}: PickerProps) {
  const id = useId();
  const policy = usePolicy();
  const live = useLiveModels();
  const accounts = useAccounts()
    .map((a) =>
      overrides[a.id] === undefined
        ? a
        : { ...a, enabled: overrides[a.id], ready: overrides[a.id] && a.installed },
    )
    .filter(
      ({ provider, enabled }) =>
        enabled &&
        cliProviders.includes(provider) &&
        allowsProvider(policy, provider) &&
        (!generators || isKept(provider)),
    );
  useEffect(() => {
    for (const entry of accounts) if (entry.ready && isKept(entry.provider)) loadModels(refOf(entry));
  }, []);
  const favorites = new Set(props.favorites);
  const all = accounts.flatMap((entry): Choice[] => {
    if (!entry.ready) return [];
    const ref = refOf(entry);
    const { provider } = ref;
    if (!isKept(provider)) return [{ id: "", name: providerNames[provider], ...ref }];
    const models = inOrder(modelsOf(live, ref), ref, order);
    if (generators && !models.some((m) => m.id === textModels[provider]))
      models.unshift({ id: textModels[provider], name: textModels[provider] });
    return models.filter((model) => !model.hidden).map((model) => ({ ...model, ...ref }));
  });
  const keyOf = (choice: Choice) => modelKey(choice, choice.id);
  const active = selection && modelKey(selection, threadModel(selection, live).id);
  const [tab, setTab] = useState<Tab>(() =>
    all.some((choice) => favorites.has(keyOf(choice))) || !accounts.length
      ? FAVORITES
      : (selection?.account ??
        selection?.provider ??
        accounts.find((a) => a.ready)?.id ??
        accounts[0].id),
  );
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [highlighted, highlight] = useState<string>();
  const searching = !!query.trim();
  const { models, older } = pickerRows({ all, tab, query, favorites, expanded });
  const apis =
    generators?.filter((api) =>
      (api.label + " " + api.model).toLowerCase().includes(query.trim().toLowerCase()),
    ) ?? [];
  const keys = [...models.map(keyOf), ...(older ? [OLDER] : []), ...apis.map((api) => api.id)];
  const current = highlighted !== undefined && keys.includes(highlighted) ? highlighted : keys[0];
  function choose(key: string | undefined) {
    if (key === OLDER && older) {
      const next = new Set(expanded);
      if (!next.delete(older.account)) next.add(older.account);
      return setExpanded(next);
    }
    const api = apis.find((api) => api.id === key);
    if (api) {
      pickApi(api);
      close();
      return;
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
            {apis.map((api) => (
              <div
                key={api.id}
                id={id + api.id}
                role="option"
                aria-selected={false}
                className={current === api.id ? "highlight" : undefined}
                onPointerMove={() => highlight(api.id)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(api.id)}
              >
                <span className="clip">
                  {api.label} · {api.model}
                </span>
              </div>
            ))}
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
  kind?: "defaultProvider" | "fallbackModel" | "textProvider";
  /** The checkouts of the project have different models. */
  mixed: boolean;
  update: (patch: PreferencePatch) => void;
  setFavorites: (keys: string[]) => void;
};
export function DefaultModel({ prefs, mixed, update, setFavorites, kind = "defaultProvider" }: Props) {
  const policy = usePolicy();
  const live = useLiveModels();
  const accounts = useAccounts();
  const [anchor, open] = useState<HTMLElement | null>(null);
  const [apis, setApis] = useState<TextApi[]>([]);
  const text = kind === "textProvider";
  const fallback = kind === "fallbackModel";
  const api = text && apis.find((item) => item.id === prefs.textProvider);
  const { defaultProvider, textProvider, fallbackModel } = prefs;
  const automatic = automaticAccount(
    prefs,
    accounts.filter((a) => allowsProvider(policy, a.provider)),
  );
  const selection = fallback
    ? (fallbackModel ?? undefined)
    : text
      ? textProvider === "thread" || isTextApi(textProvider)
        ? undefined
        : {
            provider: textProvider,
            account: prefs.textAccount || undefined,
            model:
              (textProvider === "codex" ? prefs.codexTextModel : prefs.claudeTextModel) ||
              textModels[textProvider],
          }
      : defaultProvider === "last"
        ? automatic && { ...automatic, model: defaultModel(prefs, automatic.provider) }
        : {
            provider: defaultProvider,
            account: prefs.defaultAccount || undefined,
            model: defaultModel(prefs, defaultProvider),
          };
  const effort = fallback ? (fallbackModel?.effort ?? "") : text ? prefs.textEffort : prefs.effort;
  const locked = isDecided(policy, kind);
  useEffect(() => {
    if (!text || policy?.limits.providers) return;
    let active = true;
    call("textApis").then(
      (found) => {
        if (active) setApis(found);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [text, policy?.limits.providers]);
  useEffect(() => {
    if (selection && isKept(selection.provider)) loadModels(selection);
  }, [selection?.provider, selection?.account]);
  const name = mixed
    ? t("Mixed")
    : api
      ? api.label + " · " + api.model
      : selection
        ? modelName(selection, live)
        : fallback
          ? t("None")
          : text
            ? t("The thread’s provider")
            : t("Last used");
  const label = fallback
    ? t("Fallback model")
    : text
      ? t("Text generation model")
      : t("Default model: {name}", { name });
  const pick = ({ provider, account, id }: Choice) => {
    if (fallback)
      update({ fallbackModel: { provider, ...(account && { account }), model: id, effort: "" } });
    else if (text && isKept(provider))
      update({
        textProvider: provider,
        textAccount: account ?? "",
        textEffort: provider === "codex" ? "low" : "",
        [provider === "codex" ? "codexTextModel" : "claudeTextModel"]: id,
      });
    else
      update({
        defaultProvider: provider,
        defaultAccount: account ?? "",
        ...(isKept(provider) && { [modelKeys[provider]]: id }),
      });
  };
  if (
    !accounts.some(
      (a) =>
        (prefs.providerOverrides[a.id] ?? a.enabled) &&
        a.installed &&
        allowsProvider(policy, a.provider) &&
        (!text || isKept(a.provider)),
    ) &&
    !apis.length
  )
    return (
      <span>{text ? t("No text generation providers available.") : t("No providers available")}</span>
    );
  return (
    <div className="pj-model">
      <Held when={locked}>
        <button
          type="button"
          className="pref-action"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={!!anchor}
          onClick={(e) => open(anchor ? null : e.currentTarget)}
        >
          {!mixed && selection && <Logo id={selection.provider} />}
          <span className="clip">{name}</span>
          <ChevronDown />
        </button>
      </Held>
      {!mixed && (selection ? isKept(selection.provider) : !fallback && !text) && (
        <Held when={fallback ? locked : isDecided(policy, text ? "textEffort" : "effort")}>
          <Select
            label={
              fallback
                ? t("Fallback reasoning effort")
                : text
                  ? t("Text generation reasoning effort")
                  : t("Reasoning effort")
            }
            value={effort}
            options={efforts()}
            onChange={(effort) =>
              update(
                fallback && fallbackModel
                  ? { fallbackModel: { ...fallbackModel, effort } }
                  : text
                    ? { textEffort: effort }
                    : { effort },
              )
            }
          />
        </Held>
      )}
      {anchor && (
        <Picker
          {...{ anchor, selection, setFavorites, pick }}
          generators={text ? apis : undefined}
          overrides={prefs.providerOverrides}
          pickApi={({ id }) => update({ textProvider: id, textAccount: "", textEffort: "" })}
          favorites={prefs.favoriteModels}
          order={prefs.modelOrder}
          close={() => open(null)}
        />
      )}
    </div>
  );
}
