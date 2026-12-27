import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { preferenceStore } from "@w-code/server/system/preferences";
import { defaults, freshThreadDefaults, resolvePreferences } from ".";
import { rulesOf } from "./keymap";
import { createThread } from "@w-code/web/app/state";
import { searchSettings } from "@w-code/web/settings/catalog";

const builtin = (root: string) => root;

test("the side thread destination persists across projects and resets to the panel", () => {
  using db = new Database(":memory:");
  const prefs = preferenceStore(db, builtin);
  expect(resolvePreferences(prefs.read("A")).sideThreadOpenTarget).toBe("panel");
  prefs.update("device", { sideThreadOpenTarget: "main" });
  const reopened = preferenceStore(db, builtin);
  expect(resolvePreferences(reopened.read("B")).sideThreadOpenTarget).toBe("main");
  expect(() => reopened.update("device", { sideThreadOpenTarget: "invalid" as "main" })).toThrow();
  expect(() => reopened.update("project", { sideThreadOpenTarget: "panel" }, "A")).toThrow();
  reopened.update("device", { sideThreadOpenTarget: null });
  expect(resolvePreferences(prefs.read("A")).sideThreadOpenTarget).toBe("panel");
});

test("both scopes start with a 13px editor and 14px chat and inherit device typography", () => {
  using db = new Database(":memory:");
  const prefs = preferenceStore(db, builtin);
  for (const scope of ["device", "project"] as const) {
    expect(resolvePreferences(prefs.read("A"), scope)).toMatchObject({ fontSize: 13, chatFontSize: 14 });
  }
  prefs.update("device", { fontSize: 14, chatFontSize: 15 });
  expect(() => prefs.update("project", { fontSize: 18 }, "A")).toThrow();
  expect(() => prefs.update("project", { chatFontSize: 17 }, "A")).toThrow();
  expect(resolvePreferences(prefs.read("A"))).toMatchObject({ fontSize: 14, chatFontSize: 15 });
});

test("device values span projects, per-project overrides inherit again after reset", () => {
  using db = new Database(":memory:");
  const prefs = preferenceStore(db, builtin);
  const other = preferenceStore(db, (root) => JSON.stringify([root, "custom"]), "custom");
  prefs.update("device", {
    fontSize: 18,
    defaultProvider: "claude",
    claudeModel: "opus",
    bindings: { settings: "Ctrl+K" },
  });
  prefs.update("project", { defaultProvider: "codex", bindings: { newThread: "Alt+N" } }, "A");
  prefs.update("device", { wordWrap: true });
  const effective = resolvePreferences(prefs.read("A"));
  expect(effective.fontSize).toBe(18);
  expect(effective.wordWrap).toBeTrue();
  expect(effective.defaultProvider).toBe("codex");
  expect(rulesOf(effective.bindings, "settings")[0].key).toBe("Ctrl+K");
  expect(rulesOf(effective.bindings, "newThread")[0].key).toBe("Alt+N");
  expect(resolvePreferences(prefs.read("B")).defaultProvider).toBe("claude");
  expect(prefs.read().project).toEqual({});
  expect(resolvePreferences(other.read("A"))).toEqual(defaults);
  other.update("device", { mode: "light" });
  other.update("project", { defaultProvider: "claude" }, "A");
  expect(resolvePreferences(prefs.read("A"))).toMatchObject({ mode: "dark", defaultProvider: "codex" });
  prefs.update("project", { defaultProvider: null, bindings: null }, "A");
  expect(resolvePreferences(prefs.read("A"))).toEqual(resolvePreferences(prefs.read("B")));
  expect(resolvePreferences(preferenceStore(db, builtin).read("A")).claudeModel).toBe("opus");
  expect(other.read("A")).toEqual({ device: { mode: "light" }, project: { defaultProvider: "claude" } });
});
test("invalid patches are atomic, devices and project roots cannot be selected by a caller", () => {
  using db = new Database(":memory:");
  const store = preferenceStore(db, builtin);
  expect(() => store.update("project", { codexModel: "valid", wordWrap: true }, "A")).toThrow();
  expect(() => store.update("project", { codexModel: "valid" })).toThrow("Invalid preference scope");
  expect(() => store.update("device", { codexModel: "--flag" })).toThrow();
  expect(() => store.update("device", { fontSize: -5 })).toThrow();
  expect(() => store.update("device", JSON.parse('{"__proto__":{}}'))).toThrow();
  expect(() => store.update("project", { bindings: JSON.parse('{"bogus":"a"}') }, "A")).toThrow();
  expect(() => store.update("B" as "device", { mode: "light" }, "A")).toThrow();
  expect(store.read("A")).toEqual({ device: {}, project: {} });
  expect(db.query("SELECT * FROM preferences").all()).toEqual([]);
});
test("new threads inherit matching defaults without carrying models between providers", () => {
  const thread = {
    ...createThread("claude", { project: "A" }),
    model: "example",
    effort: "high" as const,
    active: "x",
    tabs: ["x"],
  };
  expect(freshThreadDefaults(thread, defaults).model).toBe("example");
  expect(
    freshThreadDefaults(thread, { ...defaults, defaultProvider: "codex", reuseTabs: false }),
  ).toEqual({
    provider: "codex",
    access: "full-access",
    model: "",
    effort: undefined,
    tabs: [],
    active: "",
  });
  const prefs = { ...defaults, claudeModel: "custom", effort: "medium" as const };
  expect(freshThreadDefaults(thread, prefs)).toMatchObject({ model: "custom", effort: "medium" });
  // One the user hid since then is no longer offered. Every account hides its own.
  const hiding = { ...defaults, hiddenModels: ["claude:example"] };
  expect(freshThreadDefaults(thread, hiding)).toMatchObject({ model: "", effort: undefined });
  expect(freshThreadDefaults({ ...thread, account: "work" }, hiding).model).toBe("example");
});
test("new threads take the default permissions, a project can override them, and a fork keeps its parent's", () => {
  using db = new Database(":memory:");
  const store = preferenceStore(db, (root) => root);
  const home = { project: "A" };
  const fresh = (project = "A") =>
    freshThreadDefaults(createThread("codex", home), resolvePreferences(store.read(project))).access;
  expect(createThread("codex", home).access).toBe("full-access");
  expect(fresh()).toBe("full-access");
  store.update("device", { defaultAccess: "auto" });
  expect(fresh()).toBe("auto");
  store.update("project", { defaultAccess: "approval-required" }, "A");
  expect(fresh()).toBe("approval-required");
  // Another project keeps the default for all projects.
  expect(fresh("B")).toBe("auto");
  expect(() => store.update("device", { defaultAccess: "read-only" as "auto" })).toThrow();
  const parent = { ...createThread("claude", home), access: "auto-accept-edits" as const };
  expect(createThread("claude", home, parent).access).toBe("auto-accept-edits");
  const web = { desktop: false, mac: false, preferences: defaults };
  expect(searchSettings("permissions supervised", web)[0].id).toBe("defaultAccess");
});
test("setting search matches sections, descriptions and aliases and hides desktop-only actions", () => {
  const web = { desktop: false, mac: false, preferences: defaults };
  expect(searchSettings("CODEX openai", web)[0].id).toBe("codexModel");
  expect(searchSettings("editor wrap", web)[0].id).toBe("wordWrap");
  expect(searchSettings("keyboard shortcut", web).length).toBeGreaterThan(1);
  expect(searchSettings("custom frontend", web)).toEqual([]);
  expect(searchSettings("custom frontend", { ...web, desktop: true })[0].id).toBe("frontend");
});
test("setting search only offers rows that are on screen", () => {
  const web = { desktop: false, mac: false, preferences: defaults };
  expect(
    searchSettings("days of inactivity", {
      ...web,
      preferences: { ...defaults, autoSettleInactive: false },
    }),
  ).toEqual([]);
  const preferences = { ...defaults, autoSettleInactive: true };
  expect(searchSettings("days of inactivity", { ...web, preferences })[0].id).toBe("autoSettleDays");
});
test("the host refuses values no control can produce", () => {
  using db = new Database(":memory:");
  const prefs = preferenceStore(db, (root) => root);
  const wrong: Record<string, unknown>[] = [
    { glassOpacity: 101 },
    { autoSettleDays: 0 },
    { gitFetchSeconds: 1.5 },
    { providerCheckSeconds: -1 },
    { timeFormat: "swatch" },
    { diffFiles: true },
    { keepAwake: "yes" },
    { interfaceFont: 'x"; } body { display: none' },
    { hiddenNavigationEntries: ["settings"] },
    { favoriteModels: ["gemini:pro"] },
    { favoriteModels: ["claude:--resume"] },
    { hiddenModels: ["claude:--resume"] },
    { modelOrder: ["claude:--resume"] },
    { customModels: [{ key: "claude:--resume", name: "Next" }] },
    { customModels: [{ key: "claude:next", name: " " }] },
    { customModels: [{ key: "claude:next", name: "Next", like: "--resume" }] },
    { customModels: [{ key: "claude:next", name: "Next", other: 1 }] },
    { snoozePresets: [{ kind: "never" }] },
    { unknownSetting: true },
    { threadStart: "elsewhere" },
    { branchNaming: "random" },
    { textProvider: "gemini" },
    { guideProvider: "thread" },
    { claudeTextModel: "--resume" },
    { commitInstructions: "x".repeat(4001) },
    { fileGroups: { "a/b": ["x"] } },
    { projectGroupingRules: { A: "path" } },
    { defaultActions: [{ id: "a", name: "Test", icon: "test" }] },
  ];
  for (const patch of wrong)
    expect(() => prefs.update("device", patch), JSON.stringify(patch)).toThrow();
  expect(prefs.read().device).toEqual({});
  const rules = { projectGroupingRules: { A: "repository_path" } } as const;
  prefs.update("device", rules);
  expect(prefs.read().device).toEqual(rules);
  prefs.update("device", { autoSettleDays: 3, timeFormat: "24-hour" });
  prefs.update("project", { autoSettleInactive: true }, "A");
  expect(resolvePreferences(prefs.read("A"))).toMatchObject({
    autoSettleDays: 3,
    autoSettleInactive: true,
    timeFormat: "24-hour",
  });
  prefs.update("device", { threadStart: "worktree" });
  prefs.update("project", { generateTitles: false, commitInstructions: "One\n\ttwo" }, "A");
  prefs.update("project", { threadStart: "checkout", branchNaming: "semantic" }, "A");
  expect(resolvePreferences(prefs.read("B")).threadStart).toBe("worktree");
  expect(resolvePreferences(prefs.read("A"))).toMatchObject({
    threadStart: "checkout",
    branchNaming: "semantic",
    generateTitles: false,
    commitInstructions: "One\n\ttwo",
  });
  expect(resolvePreferences(prefs.read("B")).generateTitles).toBeTrue();
});

test("automatic selection uses the first installed account enabled for the project", () => {
  const previous = createThread("codex", { project: "A" });
  const accounts = [
    { id: "codex", provider: "codex" as const, installed: false, enabled: true },
    { id: "work", provider: "codex" as const, installed: true, enabled: false },
    { id: "claude", provider: "claude" as const, installed: true, enabled: true },
  ];
  const available = { accounts, limits: [] };
  expect(freshThreadDefaults(previous, defaults, available).provider).toBe("claude");
  const prefs = { ...defaults, providerOverrides: { work: true } };
  expect(freshThreadDefaults(previous, prefs, available)).toMatchObject({
    provider: "codex",
    account: "work",
  });
});

test("a provider restriction drops incompatible accounts and fallback models", () => {
  const prefs = resolvePreferences({
    policy: { organization: "Orbit", settings: {}, limits: { providers: ["claude"] } },
    device: {
      defaultProvider: "codex",
      defaultAccount: "work",
      textProvider: "codex",
      textAccount: "work",
      fallbackModel: { provider: "codex", model: "test", effort: "medium" },
    },
    project: {},
  });
  expect(prefs).toMatchObject({
    defaultProvider: "claude",
    defaultAccount: "",
    textProvider: "claude",
    textAccount: "",
    fallbackModel: null,
  });
});

test("fallback applies only while a matching account and model are exhausted", () => {
  const previous = createThread("codex", { project: "A" });
  const fallbackModel = {
    provider: "claude",
    account: "work",
    model: "sonnet",
    effort: "medium",
  } as const;
  const prefs = {
    ...defaults,
    defaultProvider: "codex" as const,
    codexModel: "gpt-test",
    fallbackModel,
  };
  const accounts = [{ id: "work", provider: "claude" as const, enabled: true, installed: true }];
  const window = { label: "Weekly", usedPercent: 100, resetsAt: 200 };
  const primary = { provider: "codex" as const, checkedAt: 90, windows: [window] };
  const availability = { now: 100, accounts, limits: [primary] };
  const fresh = (input: Parameters<typeof freshThreadDefaults>[2]) =>
    freshThreadDefaults(previous, prefs, input);
  expect(fresh(availability)).toMatchObject(fallbackModel);
  expect(fresh({ ...availability, now: 200 }).provider).toBe("codex");
  expect(fresh({ ...availability, accounts: [] }).provider).toBe("codex");
  expect(fresh({ ...availability, limits: [{ ...primary, account: "other" }] }).provider).toBe("codex");
  expect(
    fresh({
      ...availability,
      limits: [{ ...primary, windows: [{ ...window, label: "Session · Another model" }] }],
    }).provider,
  ).toBe("codex");
  expect(fresh({ ...availability, limits: [primary, { ...primary, ...fallbackModel }] }).provider).toBe(
    "codex",
  );
  expect(
    freshThreadDefaults(previous, { ...prefs, providerOverrides: { work: false } }, availability)
      .provider,
  ).toBe("codex");
});

test("Threads settings are searchable and stored at their intended scope", () => {
  using db = new Database(":memory:");
  const store = preferenceStore(db, builtin);
  const fallbackModel = { provider: "claude", model: "haiku", effort: "low" } as const;
  store.update("device", { ghqCloneLayout: true, fallbackModel });
  store.update("project", { streaming: "turn" }, "A");
  expect(resolvePreferences(store.read("A"))).toMatchObject({
    ghqCloneLayout: true,
    fallbackModel,
    streaming: "turn",
  });
  expect(resolvePreferences(store.read("B")).streaming).toBe("paragraph");
  expect(() => store.update("project", { fallbackModel }, "A")).toThrow();
  expect(() =>
    store.update("device", { fallbackModel: { ...fallbackModel, model: "--bad" } }),
  ).toThrow();
  for (const query of ["ghq", "fallback model", "resume after usage limits", "response streaming"])
    expect(searchSettings(query, { desktop: false, mac: false, preferences: defaults })[0].page).toBe(
      "Threads",
    );
});
