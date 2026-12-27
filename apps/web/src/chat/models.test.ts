import { expect, test } from "bun:test";
import {
  composerModelName,
  effortGlyph,
  effortLabel,
  modelKey,
  modelName,
  pickerRows,
  searchModels,
  stepEffort,
  threadEffort,
  threadModel,
  type Choice,
  type Live,
} from "./models";

const live: Live = {
  codex: [
    {
      id: "gpt-6.3-astra",
      name: "GPT-6.3 Astra",
      effort: "medium",
      efforts: [{ id: "low" }, { id: "medium" }, { id: "high" }, { id: "max" }, { id: "ultra" }],
    },
    { id: "gpt-6-luna", name: "GPT-6 Luna", efforts: [] },
  ],
  claude: [
    { id: "claude-opus-5-6", name: "Opus 5.6" },
    { id: "claude-fable-5-2", name: "Fable 5.2" },
    { id: "claude-opus-5-5", name: "Opus 5.5", legacy: true },
    { id: "claude-sonnet-5-5", name: "Sonnet 5.5", legacy: true },
  ],
};
const all = (["codex", "claude"] as const).flatMap((provider) =>
  live[provider]!.map((model): Choice => ({ ...model, provider })),
);
const ids = (models: readonly Choice[]) => models.map((model) => model.id);
const none = new Set<string>();

test("the composer shortens GPT labels and keeps other model names intact", () => {
  const thread = { provider: "codex" as const, model: "gpt-6.3-astra" };
  const dashed = { codex: [{ id: thread.model, name: "GPT-6.3-Astra" }] };
  expect(composerModelName(thread, dashed)).toBe("6.3 Astra");
  expect(composerModelName(thread, live)).toBe("6.3 Astra");
  expect(composerModelName({ ...thread, model: "custom-1" }, live)).toBe("custom-1");
});

test("a thread without a model runs the first one its CLI reports", () => {
  expect(threadModel({ provider: "claude", model: "" }, live).id).toBe("claude-opus-5-6");
  expect(modelName({ provider: "claude", model: "" }, live)).toBe("Opus 5.6");
  expect(modelName({ provider: "codex", model: "gpt-6-luna" }, live)).toBe("GPT-6 Luna");
  // An ID the CLI does not list shows as it is.
  expect(modelName({ provider: "codex", model: "custom-1" }, live)).toBe("custom-1");
});

test("until a CLI answers, an unset model names only the provider", () => {
  expect(threadModel({ provider: "claude", model: "" }, {})).toEqual({ id: "", model: undefined });
  expect(modelName({ provider: "claude", model: "" }, {})).toBe("Claude Code");
  expect(modelName({ provider: "claude", model: "claude-fable-5-2" }, {})).toBe("Fable 5.2");
});

test("a run takes the thread's level only when the model offers it", () => {
  const [astra, luna] = live.codex!;
  expect(threadEffort(astra, undefined)).toBe("medium");
  expect(threadEffort(astra, "ultra")).toBe("ultra");
  expect(threadEffort(astra, "xhigh")).toBe("medium");
  expect(threadEffort(luna, "high")).toBeUndefined();
  // A model the CLI did not describe keeps the three levels every model has.
  expect(threadEffort(undefined, "high")).toBe("high");
  expect(threadEffort(undefined, "max")).toBeUndefined();
});

test("levels above the bar scale keep their names", () => {
  const levels = live.codex![0].efforts!;
  expect(effortGlyph(levels, "low")).toEqual({ count: 3, filled: 1 });
  expect(effortGlyph(levels, "high")).toEqual({ count: 3, filled: 3 });
  expect(effortGlyph(levels, "max")).toBeNull();
  expect(effortGlyph([{ id: "none" }, { id: "low" }, { id: "high" }], "none")).toEqual({
    count: 2,
    filled: 0,
  });
  expect(effortLabel("xhigh")).toBe("Extra High");
  expect(effortLabel("max")).toBe("Max");
});

test("a provider lists its favorites first and folds its older models", () => {
  const favorites = new Set(["claude:claude-sonnet-5-5"]);
  const rows = (expanded: boolean) =>
    pickerRows({
      all,
      tab: "claude",
      query: "",
      favorites,
      expanded: new Set(expanded ? ["claude" as const] : []),
    });
  expect(ids(rows(false).models)).toEqual(["claude-sonnet-5-5", "claude-opus-5-6", "claude-fable-5-2"]);
  expect(rows(false).older).toEqual({ account: "claude", expanded: false });
  expect(ids(rows(true).models)).toEqual([
    "claude-sonnet-5-5",
    "claude-opus-5-6",
    "claude-fable-5-2",
    "claude-opus-5-5",
  ]);
  const codex = pickerRows({ all, tab: "codex", query: "", favorites, expanded: new Set() });
  expect(codex.older).toBeUndefined();
  const starred = pickerRows({ all, tab: "favorites", query: "", favorites, expanded: new Set() });
  expect(ids(starred.models)).toEqual(["claude-sonnet-5-5"]);
});

test("each account of a provider lists and stars its own models", () => {
  const work = { provider: "claude", account: "w1" } as const;
  const own = { id: "claude-opus-5-6", name: "Opus 5.6" };
  const both = [...all, { ...own, ...work, source: "Work" }];
  const favorites = new Set([modelKey(work, own.id)]);
  const rows = (tab: string) => pickerRows({ all: both, tab, query: "", favorites, expanded: none });
  expect(rows("w1").models.map((model) => model.account)).toEqual(["w1"]);
  expect(rows("claude").models.map((model) => model.account)).toEqual([undefined, undefined]);
  expect(rows("favorites").models.map((model) => model.account)).toEqual(["w1"]);
  expect(searchModels(both, "opus work", none).map((model) => model.account)).toEqual(["w1"]);
  expect(modelName({ ...work, model: "" }, { ...live, w1: [{ id: "x", name: "X" }] })).toBe("X");
});

test("search spans every provider and ranks names before providers", () => {
  expect(ids(searchModels(all, "opus", none))).toEqual(["claude-opus-5-6", "claude-opus-5-5"]);
  expect(ids(searchModels(all, "opus", new Set(["claude:claude-opus-5-5"])))).toEqual([
    "claude-opus-5-5",
    "claude-opus-5-6",
  ]);
  expect(ids(searchModels(all, "fable 5.2", none))).toEqual(["claude-fable-5-2"]);
  expect(ids(searchModels(all, "codex luna", none))).toEqual(["gpt-6-luna"]);
  expect(ids(searchModels(all, "claude", none))).toHaveLength(4);
  expect(searchModels(all, "gemini", none)).toEqual([]);
  // Older models are found too, and no toggle hides them.
  expect(pickerRows({ all, tab: "codex", query: "5.5", favorites: none, expanded: new Set() })).toEqual({
    models: all.filter((model) => model.name.endsWith("5.5")),
  });
});

test("effort goes one level at a time and stops at both ends", () => {
  const [model, plain] = live.codex!;
  expect(stepEffort(model, "low", 1)).toBe("medium");
  expect(stepEffort(model, "low", -1)).toBeUndefined();
  expect(stepEffort(model, "ultra", 1)).toBeUndefined();
  expect(stepEffort(undefined, undefined, 1)).toBe("high");
  expect(stepEffort(undefined, undefined, -1)).toBe("low");
  expect(stepEffort(plain, undefined, 1)).toBeUndefined();
});
