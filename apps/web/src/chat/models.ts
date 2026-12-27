import { accountId, type AccountRef } from "@w-code/agents/accounts";
import type { EffortLevel, Model } from "@w-code/agents/catalog";
import { findModel } from "@w-code/agents/modelOptions";
import { firstModel, modelKey } from "@w-code/agents/ownModels";
import { providerNames as names } from "@w-code/agents/providers";
import type { Provider, Thread } from "@w-code/contracts";

export { modelKey, names };
type Runs = Pick<Thread, "provider" | "account" | "model">;

/** What the CLI of each account reported, by account ID, for those that have answered. */
export type Live = Partial<Record<string, Model[]>>;
/** `source` names the account where a provider has several. */
export type Choice = Model & AccountRef & { source?: string };
/** The favorites, or the ID of an account. */
export type Tab = string;
export const FAVORITES = "favorites";

const basicEfforts: EffortLevel[] = [{ id: "low" }, { id: "medium" }, { id: "high" }];
// Offered while a CLI reports no models of its own.
const listed: Partial<Record<Provider, Model[]>> = {
  codex: [
    { id: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
    { id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
  ],
  claude: [
    { id: "claude-opus-5-5", name: "Opus 5.5" },
    { id: "claude-fable-5-2", name: "Fable 5.2" },
    { id: "claude-sonnet-5-5", name: "Sonnet 5.5" },
  ],
};
const unlisted: Model[] = [{ id: "default", name: "Default model", efforts: [] }];

export function modelsOf(live: Live, ref: AccountRef) {
  const own = live[accountId(ref)] ?? [];
  if (own.some((model) => !model.custom)) return own;
  return [...(listed[ref.provider] ?? unlisted), ...own];
}

/** The model a thread runs: its own, or the one its CLI reports first. */
export function threadModel(thread: Runs, live: Live) {
  const id = thread.model || firstModel(live[accountId(thread)] ?? [])?.id || "";
  return { id, model: findModel(modelsOf(live, thread), id) };
}

export function modelName(thread: Runs, live: Live) {
  const { id, model } = threadModel(thread, live);
  return model?.name ?? (id || names[thread.provider]);
}

export function composerModelName(thread: Runs, live: Live) {
  const name = modelName(thread, live);
  return /^gpt-/i.test(name) ? name.slice(4).replace(/^(\d+(?:\.\d+)?)-/, "$1 ") : name;
}

const effortNames: Record<string, string> = { xhigh: "Extra High" };
export const effortLabel = (id: string) => effortNames[id] ?? id[0].toUpperCase() + id.slice(1);
/** A model the CLI did not describe takes the three levels every model has. */
export const effortsOf = (model: Model | undefined) => model?.efforts ?? basicEfforts;

/** The level a run uses: the thread's when the model offers it, else the model's own. */
export function threadEffort(model: Model | undefined, effort: string | undefined) {
  return effort && effortsOf(model).some((level) => level.id === effort) ? effort : model?.effort;
}

/** The next level in a direction. A CLI that does not say its own is taken to be in the middle. */
export function stepEffort(model: Model | undefined, effort: string | undefined, by: 1 | -1) {
  const levels = effortsOf(model);
  const at = levels.findIndex((level) => level.id === effort);
  return levels[(at < 0 ? Math.floor((levels.length - 1) / 2) : at) + by]?.id;
}

// T3 Code's EffortGlyph: these sit above the bar scale and keep their names.
const namedLevels = new Set(["max", "ultra", "persistent"]);
const offLevels = new Set(["off", "none"]);

/** Bars for an ordinary level: one per level, filled up to the current one. */
export function effortGlyph(levels: readonly EffortLevel[], current: string) {
  const bars = levels.filter((level) => !namedLevels.has(level.id));
  const index = bars.findIndex((level) => level.id === current);
  if (bars.length < 2 || bars.length > 7 || index < 0) return null;
  const startsAtOff = offLevels.has(bars[0].id);
  return {
    count: startsAtOff ? bars.length - 1 : bars.length,
    filled: startsAtOff ? index : index + 1,
  };
}

const fold = (text: string) => text.toLowerCase().trim().replace(/\s+/g, " ");

function matchScore(field: string, token: string, base: number) {
  if (field === token) return base;
  if (field.startsWith(token)) return base + 2;
  const at = field.indexOf(token);
  if (at < 0) return null;
  return /[^\p{L}\p{N}]/u.test(field[at - 1]) ? base + 4 : base + 6;
}

/** T3 Code's rankModelPickerSearch: every word must match, names before providers before IDs. */
export function searchModels(items: readonly Choice[], query: string, favorites: ReadonlySet<string>) {
  const tokens = fold(query).split(" ").filter(Boolean);
  return items
    .flatMap((item, order) => {
      const favorite = favorites.has(modelKey(item, item.id));
      const name = fold(item.name);
      if (tokens.join(" ") === name) return [{ item, score: -1000, favorite, order }];
      const fields = [
        [name, 0],
        [item.provider, 30],
        [fold(names[item.provider]), 40],
        [fold(item.source ?? ""), 40],
        [fold(item.id), 60],
      ] as const;
      let score = favorite ? -24 : 0;
      for (const token of tokens) {
        const scores = fields.flatMap(([field, base]) => matchScore(field, token, base) ?? []);
        if (!scores.length) return [];
        score += Math.min(...scores);
      }
      return [{ item, score, favorite, order }];
    })
    .sort((a, b) => a.score - b.score || Number(b.favorite) - Number(a.favorite) || a.order - b.order)
    .map((entry) => entry.item);
}

/**
 * The rows of one tab. An account lists its favorites first and folds its older models behind
 * a toggle. Search and Favorites stay flat.
 */
export function pickerRows(input: {
  all: readonly Choice[];
  tab: Tab;
  query: string;
  favorites: ReadonlySet<string>;
  expanded: ReadonlySet<string>;
}): { models: Choice[]; older?: { account: string; expanded: boolean } } {
  const { all, tab, favorites } = input;
  const favorite = (item: Choice) => favorites.has(modelKey(item, item.id));
  if (input.query.trim()) return { models: searchModels(all, input.query, favorites) };
  if (tab === FAVORITES) return { models: all.filter(favorite) };
  const own = all.filter((item) => accountId(item) === tab);
  const older = own.filter((item) => item.legacy && !favorite(item));
  const current = [...own.filter(favorite), ...own.filter((item) => !item.legacy && !favorite(item))];
  if (!older.length) return { models: current };
  const expanded = input.expanded.has(tab);
  return { models: expanded ? [...current, ...older] : current, older: { account: tab, expanded } };
}
