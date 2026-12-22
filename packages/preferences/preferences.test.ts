import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { preferenceStore } from "../host/preferences";
import { binding, defaults, freshThreadDefaults, resolvePreferences } from "./index";
import { createThread } from "../../apps/workbench/state";
import { searchSettings } from "../../apps/workbench/settings/catalog";

test("both scopes start with 13px fonts and project overrides cannot mask device typography", () => {
  using db = new Database(":memory:");
  const prefs = preferenceStore(db, "A", "A");
  for (const scope of ["device", "project"] as const) {
    expect(resolvePreferences(prefs.read(), scope)).toMatchObject({ fontSize: 13, chatFontSize: 13 });
  }
  prefs.update("device", { fontSize: 14, chatFontSize: 15 });
  expect(() => prefs.update("project", { fontSize: 18 })).toThrow();
  expect(() => prefs.update("project", { chatFontSize: 17 })).toThrow();
  expect(resolvePreferences(prefs.read())).toMatchObject({ fontSize: 14, chatFontSize: 15 });
});

test("device values span projects, per-project overrides inherit again after reset", () => {
  using db = new Database(":memory:");
  const a = preferenceStore(db, "A", "A");
  const b = preferenceStore(db, "B", "B");
  const other = preferenceStore(db, "A", "custom");
  a.update("device", {
    fontSize: 18,
    defaultProvider: "claude",
    claudeModel: "opus",
    bindings: { settings: "Ctrl+K" },
  });
  a.update("project", { defaultProvider: "codex", bindings: { newThread: "Alt+N" } });
  b.update("device", { wordWrap: true });
  const effective = resolvePreferences(a.read());
  expect(effective.fontSize).toBe(18);
  expect(effective.wordWrap).toBeTrue();
  expect(effective.defaultProvider).toBe("codex");
  expect(binding(effective, "settings")).toBe("Ctrl+K");
  expect(binding(effective, "newThread")).toBe("Alt+N");
  expect(resolvePreferences(b.read()).defaultProvider).toBe("claude");
  expect(resolvePreferences(other.read())).toEqual(defaults);
  other.update("device", { mode: "light" });
  expect(resolvePreferences(a.read()).mode).toBe("dark");
  a.update("project", { defaultProvider: null, bindings: null });
  expect(resolvePreferences(a.read())).toEqual(resolvePreferences(b.read()));
  expect(resolvePreferences(preferenceStore(db, "A", "A").read()).claudeModel).toBe("opus");
});
test("invalid patches are atomic, devices and project roots cannot be selected by a caller", () => {
  using db = new Database(":memory:");
  const store = preferenceStore(db, "A", "A");
  expect(() => store.update("project", { codexModel: "valid", wordWrap: true })).toThrow();
  expect(() => store.update("device", { codexModel: "--flag" })).toThrow();
  expect(() => store.update("device", { fontSize: -5 })).toThrow();
  expect(() => store.update("device", JSON.parse('{"__proto__":{}}'))).toThrow();
  expect(() => store.update("project", { bindings: JSON.parse('{"bogus":"a"}') })).toThrow();
  expect(() => store.update("B" as "device", { mode: "light" })).toThrow();
  expect(store.read()).toEqual({ device: {}, project: {} });
});
test("new threads inherit matching defaults without carrying models between providers", () => {
  const thread = {
    ...createThread("claude"),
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
});
test("new threads take the default permissions, a project can override them, and a fork keeps its parent's", () => {
  using db = new Database(":memory:");
  const store = preferenceStore(db, "A", "A");
  const fresh = () =>
    freshThreadDefaults(createThread("codex"), resolvePreferences(store.read())).access;
  expect(createThread("codex").access).toBe("full-access");
  expect(fresh()).toBe("full-access");
  store.update("device", { defaultAccess: "auto" });
  expect(fresh()).toBe("auto");
  store.update("project", { defaultAccess: "approval-required" });
  expect(fresh()).toBe("approval-required");
  expect(() => store.update("device", { defaultAccess: "read-only" as "auto" })).toThrow();
  const parent = { ...createThread("claude"), access: "auto-accept-edits" as const };
  expect(createThread("claude", parent).access).toBe("auto-accept-edits");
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
  expect(searchSettings("days of inactivity", web)).toEqual([]);
  const preferences = { ...defaults, autoSettleInactive: true };
  expect(searchSettings("days of inactivity", { ...web, preferences })[0].id).toBe("autoSettleDays");
});
test("the host refuses values no control can produce", () => {
  using db = new Database(":memory:");
  const prefs = preferenceStore(db, "A", "A");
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
    { snoozePresets: [{ kind: "never" }] },
    { unknownSetting: true },
  ];
  for (const patch of wrong)
    expect(() => prefs.update("device", patch), JSON.stringify(patch)).toThrow();
  expect(prefs.read().device).toEqual({});
  prefs.update("device", { autoSettleDays: 3, timeFormat: "24-hour" });
  prefs.update("project", { autoSettleInactive: true });
  expect(resolvePreferences(prefs.read())).toMatchObject({
    autoSettleDays: 3,
    autoSettleInactive: true,
    timeFormat: "24-hour",
  });
});
