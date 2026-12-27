import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, EllipsisVertical, Plus, Star, StarOutline } from "@w-code/icons";
import { accountId, refOf } from "@w-code/agents/accounts";
import type { Model } from "@w-code/agents/catalog";
import { findModel } from "@w-code/agents/modelOptions";
import { customModelsOf, inOrder, modelKey, type CustomModel } from "@w-code/agents/ownModels";
import { modelPattern, type Preferences } from "@w-code/preferences";
import type { ShownAccount } from "../agents/accounts";
import { loadModels, useLiveModels } from "../chat/useModels";
import { counted, t } from "../i18n";
import { lower } from "../palette/match";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/dialogs";
import { MenuButton } from "../ui/MenuButton";
import { Switch } from "../ui/Switch";
import { TextField } from "../ui/TextField";
import { Choice, Group } from "./Controls";

type Custom = { id: string; name: string; like?: string };
type EditorProps = {
  entry: Custom;
  reported: readonly Model[];
  save: (entry: Custom) => void;
  cancel: () => void;
};
/** T3 Code's CustomModelEditor. */
function ModelEditor({ entry, reported, save, cancel }: EditorProps) {
  const [name, setName] = useState(entry.name);
  const [like, setLike] = useState(entry.like ?? "");
  const submit = () => save({ id: entry.id, name: name.trim() || entry.id, ...(like && { like }) });
  return (
    <div
      className="model-editor"
      role="group"
      aria-label={t("Edit {name}", { name: entry.name })}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.defaultPrevented) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancel();
        }
        if (e.key === "Enter" && e.target instanceof HTMLInputElement) submit();
      }}
    >
      <label>
        {t("Display name")}
        <TextField
          size="sm"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder={entry.id}
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {reported.length > 0 && (
        <div>
          <span>{t("Options shown in the composer")}</span>
          <Choice
            title={t("Copy options from a built-in model")}
            value={reported.some((model) => model.id === like) ? like : ""}
            options={{
              "": t("Copy from…"),
              ...Object.fromEntries(reported.map((model) => [model.id, model.name])),
            }}
            select={setLike}
          />
        </div>
      )}
      <div className="model-editor-actions">
        <Button onClick={submit}>{t("Save")}</Button>
        <Button variant="ghost" onClick={cancel}>
          {t("Cancel")}
        </Button>
      </div>
    </div>
  );
}

type RowProps = {
  model: Model;
  favorite: boolean;
  hidden: boolean;
  labels: string[];
  star: () => void;
  /** Absent where the order cannot be changed. */
  move?: { up?: () => void; down?: () => void };
  /** Whether another row has a menu, so this one keeps the space for it. */
  menus: boolean;
  edit: () => void;
  remove: () => void;
  show: (shown: boolean) => void;
};
/** Whether the ID says no more than the name, like "Claude Opus 5" and "claude-opus-5". */
function repeats({ id, name }: Model) {
  const fold = (text: string) => text.toLowerCase().replaceAll(/[\s._-]+/g, "-");
  return fold(id) === fold(name);
}
/** T3 Code's ProviderModelRow. */
function ModelRow(props: RowProps) {
  const { model, favorite, hidden, labels, star, move, menus, edit, remove, show } = props;
  const { id, name, custom } = model;
  return (
    <div className="model-row" data-model={id} data-hidden={hidden}>
      <span className="model-name" data-tip={id}>
        <span className="clip">{name}</span>
        {custom && <small>{t("custom")}</small>}
        {!repeats(model) && <code className="clip">{id}</code>}
        {labels.length > 0 && <small>{labels.join(" · ")}</small>}
      </span>
      {move && (
        <span className="model-move">
          <Button
            size="icon-xs"
            variant="muted"
            data-tip={t("Move up")}
            aria-label={t("Move {name} up", { name })}
            disabled={!move.up}
            onClick={move.up}
          >
            <ArrowUp />
          </Button>
          <Button
            size="icon-xs"
            variant="muted"
            data-tip={t("Move down")}
            aria-label={t("Move {name} down", { name })}
            disabled={!move.down}
            onClick={move.down}
          >
            <ArrowDown />
          </Button>
        </span>
      )}
      {custom ? (
        <MenuButton
          size="icon-sm"
          variant="muted"
          data-tip={t("More actions")}
          aria-label={t("More actions for {name}", { name })}
          label={t("More actions for {name}", { name })}
          items={[
            { label: t("Edit name and options"), action: edit },
            { label: t("Remove"), action: remove, destructive: true },
          ]}
        >
          <EllipsisVertical />
        </MenuButton>
      ) : (
        menus && <span className="model-no-menu" />
      )}
      <Button
        size="icon-xs"
        variant="muted"
        className="model-star"
        data-tip={favorite ? t("Remove from favorites") : t("Add to favorites")}
        aria-label={
          favorite ? t("Remove {name} from favorites", { name }) : t("Add {name} to favorites", { name })
        }
        aria-pressed={favorite}
        onClick={star}
      >
        {favorite ? <Star /> : <StarOutline />}
      </Button>
      <span
        className="pref-control"
        data-tip={
          custom
            ? t("Custom models are always shown in the picker")
            : hidden
              ? t("Hidden from picker")
              : t("Shown in picker")
        }
      >
        <Switch
          size="sm"
          label={t("Show {name} in the model picker", { name })}
          checked={!hidden}
          disabled={custom}
          onChange={show}
        />
      </span>
    </div>
  );
}

const FILTER_FROM = 9;
// Folding away only a few rows costs a click and saves no space.
const FOLD_FROM = 26;
const FOLD_TO = 20;
const examples: Partial<Record<ShownAccount["provider"], string>> = {
  codex: "gpt-6.7-codex-ultra-preview",
  claude: "claude-sonnet-5",
};
const groups = { favorite: "Favorites", visible: "All", hidden: "Hidden from picker" };
type GroupName = keyof typeof groups;

type Props = {
  account: ShownAccount;
  prefs: Preferences;
  /** Whether threads of the provider take a model that its CLI does not list. */
  extendable: boolean;
  write: (patch: Partial<Preferences>) => void;
};
/** The models of one account, after T3 Code's ProviderModelsSection. */
export function ProviderModels({ account, prefs, extendable, write }: Props) {
  const ref = refOf(account);
  const live = useLiveModels()[accountId(ref)];
  // A save that changes how the CLI starts forgets its models.
  useEffect(() => {
    if (account.ready) loadModels(ref);
  }, [account.ready, live === undefined]);
  const [adding, add] = useState(false);
  const [id, setId] = useState("");
  const [problem, setProblem] = useState("");
  const [editing, edit] = useState<string>();
  const [query, setQuery] = useState("");
  // A row that was just switched keeps its place, so it can be switched back.
  const [held, hold] = useState<Readonly<Record<string, boolean>>>({});
  const [unfolded, unfold] = useState(false);
  // One that was just moved or lost its star stays on screen, even if the fold hides its new place.
  const [kept, keep] = useState<readonly string[]>([]);
  const [removing, setRemoving] = useState<Custom>();
  const { customModels, hiddenModels, favoriteModels, modelOrder } = prefs;

  const keyOf = (model: { id: string }) => modelKey(ref, model.id);
  const isFavorite = (model: Model) => favoriteModels.includes(keyOf(model));
  const isHidden = (model: Model) => !model.custom && hiddenModels.includes(keyOf(model));
  const groupOf = (model: Model): GroupName =>
    isFavorite(model)
      ? "favorite"
      : !model.custom && (held[model.id] ?? isHidden(model))
        ? "hidden"
        : "visible";

  const reported = (live ?? []).filter((model) => !model.custom);
  const custom = customModelsOf(ref, prefs);
  const own = custom.map((entry): Model => ({ id: entry.id, name: entry.name, custom: true }));
  const known = [...reported, ...own];
  // A favorite the CLI no longer lists needs a row too, or its star could never be cleared.
  const prefix = modelKey(ref, "");
  const lost = favoriteModels.flatMap((key): Model[] => {
    const id = key.slice(prefix.length);
    return key.startsWith(prefix) && !known.some((model) => model.id === id) ? [{ id, name: id }] : [];
  });
  const sorted = inOrder([...known, ...lost], ref, modelOrder);
  const shown = (Object.keys(groups) as GroupName[]).flatMap((group) =>
    sorted.filter((model) => groupOf(model) === group),
  );
  const favorites = shown.filter(isFavorite).length;
  const hidden = shown.filter(isHidden).length;
  const filterable = known.length >= FILTER_FROM;
  const words = filterable ? lower(query.trim()) : "";
  const matches = shown.filter(({ id, name }) => lower(name + "\n" + id).includes(words));
  const short =
    matches.length < FOLD_FROM
      ? matches
      : matches.filter(
          (model, i) => i < FOLD_TO || model.custom || isFavorite(model) || kept.includes(model.id),
        );
  const visible = unfolded ? matches : short;
  // What one click hides or shows: the models the filter leaves, and only those it changes.
  const switchable = matches.filter((model) => reported.includes(model));
  const showing = switchable.filter((model) => !isHidden(model));
  const count = showing.length || switchable.length;
  const reasons = reported.some((model) => model.efforts?.length);

  const without = (keys: readonly string[], key: string) => keys.filter((other) => other !== key);
  const toggled = (keys: readonly string[], key: string) =>
    keys.includes(key) ? without(keys, key) : [...keys, key];
  const [undo, setUndo] = useState<{ keys: string[]; hidden: boolean }>();
  useEffect(() => {
    if (!undo) return;
    const timeout = setTimeout(() => setUndo(undefined), 8000);
    return () => clearTimeout(timeout);
  }, [undo]);
  function toggleAll() {
    hold({});
    const keys = (showing.length ? showing : switchable).map(keyOf);
    setUndo({ keys, hidden: !!showing.length });
    const others = hiddenModels.filter((key) => !keys.includes(key));
    write({ hiddenModels: showing.length ? [...others, ...keys] : others });
  }
  /** Swaps a model with a neighbour, if that one is in the same group. */
  function mover(index: number, by: 1 | -1) {
    const other = shown[index + by];
    if (!other || groupOf(other) !== groupOf(shown[index])) return;
    return () => {
      keep([...kept, shown[index].id]);
      const keys = shown.map(keyOf);
      [keys[index], keys[index + by]] = [keys[index + by], keys[index]];
      write({ modelOrder: [...modelOrder.filter((key) => !keys.includes(key)), ...keys] });
    };
  }
  function cancel() {
    add(false);
    setId("");
    setProblem("");
  }
  function submit() {
    const model = id.trim();
    const wrong = !model
      ? t("Enter a model ID.")
      : !modelPattern.test(model)
        ? t("Use only letters, digits and . _ : @ / [ ] - in a model ID.")
        : findModel(reported, model)
          ? t("That model is already built in.")
          : custom.some((entry) => entry.id === model) && t("That custom model is already saved.");
    if (wrong) return setProblem(wrong);
    write({ customModels: [...customModels, { key: keyOf({ id: model }), name: model }] });
    setQuery("");
    cancel();
  }
  function saveModel({ id, ...model }: Custom) {
    const next: CustomModel = { key: keyOf({ id }), ...model };
    write({ customModels: customModels.map((entry) => (entry.key === next.key ? next : entry)) });
    edit(undefined);
  }
  function removeModel({ id }: Custom) {
    const key = keyOf({ id });
    write({
      customModels: customModels.filter((entry) => entry.key !== key),
      favoriteModels: without(favoriteModels, key),
      modelOrder: without(modelOrder, key),
    });
  }
  const bulk = reported.length > 1 && count > 0 && (
    <Button size="xs" variant="outline" onClick={toggleAll}>
      {words
        ? showing.length
          ? counted(count, "Hide {count} match", "Hide {count} matches")
          : counted(count, "Show {count} match", "Show {count} matches")
        : showing.length
          ? t("Hide all")
          : t("Show all")}
    </Button>
  );
  return (
    <Group
      title={t("Models")}
      description={
        !shown.length
          ? t("No models yet. They appear here once this provider is set up.")
          : reported.length
            ? t("Turn a model off to hide it from the model picker.")
            : undefined
      }
      action={
        <div className="model-buttons">
          {!filterable && bulk}
          {extendable && (
            <Button size="xs" variant="outline" aria-expanded={adding} onClick={() => add(true)}>
              <Plus />
              {t("Add custom model")}
            </Button>
          )}
        </div>
      }
    >
      <div className="provider-models">
        {adding && (
          <div className="model-new">
            <label>
              {t("Model ID")}
              <TextField
                size="sm"
                autoFocus
                aria-invalid={!!problem}
                placeholder={examples[account.provider]}
                autoComplete="off"
                spellCheck={false}
                maxLength={200}
                value={id}
                onChange={(e) => {
                  setId(e.target.value);
                  setProblem("");
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") submit();
                  if (e.key !== "Escape") return;
                  e.preventDefault();
                  e.stopPropagation();
                  cancel();
                }}
              />
            </label>
            {problem && <p role="alert">{problem}</p>}
            <div className="model-editor-actions">
              <Button onClick={submit}>{t("Add")}</Button>
              <Button variant="ghost" onClick={cancel}>
                {t("Cancel")}
              </Button>
            </div>
          </div>
        )}
        {filterable && (
          <div className="model-bar">
            <TextField
              size="sm"
              aria-label={t("Filter models")}
              placeholder={t("Filter models")}
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape" || e.nativeEvent.isComposing || !query) return;
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
              }}
            />
            <span>
              {[
                counted(known.length, "{count} model", "{count} models"),
                favorites > 0 && counted(favorites, "{count} favorite", "{count} favorites"),
                hidden > 0 && t("{count} hidden", { count: hidden }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            {bulk}
          </div>
        )}
        {undo && (
          <div role="status" className="model-undo">
            <span>
              {undo.hidden
                ? counted(
                    undo.keys.length,
                    "{count} model hidden from the model picker",
                    "{count} models hidden from the model picker",
                  )
                : counted(
                    undo.keys.length,
                    "{count} model shown in the model picker",
                    "{count} models shown in the model picker",
                  )}
            </span>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                const others = hiddenModels.filter((key) => !undo.keys.includes(key));
                write({ hiddenModels: undo.hidden ? others : [...others, ...undo.keys] });
                setUndo(undefined);
                hold({});
              }}
            >
              {t("Undo")}
            </Button>
          </div>
        )}
        {words && !matches.length && (
          <div className="model-none">
            <span>{t("No models match.")}</span>
            <Button variant="outline" onClick={() => setQuery("")}>
              {t("Clear filter")}
            </Button>
          </div>
        )}
        <div className="model-rows" role="group" aria-label={t("Models")}>
          {visible.map((model, i) => {
            const key = keyOf(model);
            const group = groupOf(model);
            const index = shown.indexOf(model);
            const starts = !visible[i - 1] || groupOf(visible[i - 1]) !== group;
            const entry = editing === model.id && custom.find(({ id }) => id === model.id);
            return (
              <div key={model.id}>
                {starts && (favorites > 0 || group === "hidden") && <h4>{t(groups[group])}</h4>}
                <ModelRow
                  model={model}
                  favorite={isFavorite(model)}
                  hidden={isHidden(model)}
                  labels={[
                    ...(model.speeds?.length ? [t("Fast mode")] : []),
                    ...(reasons && model.efforts && !model.efforts.length ? [t("No reasoning")] : []),
                  ]}
                  star={() => {
                    keep([...kept, model.id]);
                    write({ favoriteModels: toggled(favoriteModels, key) });
                  }}
                  menus={custom.length > 0}
                  move={words ? undefined : { up: mover(index, -1), down: mover(index, 1) }}
                  edit={() => edit(editing === model.id ? undefined : model.id)}
                  remove={() => setRemoving(custom.find(({ id }) => id === model.id))}
                  show={(on) => {
                    setUndo(undefined);
                    hold({ ...held, [model.id]: held[model.id] ?? isHidden(model) });
                    write({ hiddenModels: on ? without(hiddenModels, key) : [...hiddenModels, key] });
                  }}
                />
                {entry && (
                  <ModelEditor
                    entry={entry}
                    reported={reported}
                    save={saveModel}
                    cancel={() => edit(undefined)}
                  />
                )}
              </div>
            );
          })}
        </div>
        {short.length < matches.length && (
          <Button variant="outline" aria-expanded={unfolded} onClick={() => unfold(!unfolded)}>
            {unfolded
              ? t("Show less")
              : words
                ? t("Show all {count} matches", { count: matches.length })
                : t("Show all {count} models", { count: matches.length })}
          </Button>
        )}
      </div>
      {removing && (
        <ConfirmDialog
          dialog={{
            title: t("Remove {name}?", { name: removing.name }),
            description: t("This also removes its options, favorite and place in the list."),
            confirmLabel: t("Remove"),
            destructive: true,
            onConfirm: () => removeModel(removing),
          }}
          close={() => setRemoving(undefined)}
        />
      )}
    </Group>
  );
}
