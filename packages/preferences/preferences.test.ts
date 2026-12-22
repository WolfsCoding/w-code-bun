import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { preferenceStore } from "../host/preferences";
import { binding, defaults, freshThreadDefaults, resolvePreferences } from "./index";
import { createThread } from "../../apps/workbench/state";
import { searchSettings } from "../../apps/workbench/settings/catalog";

const builtin = (root: string) => root;

test("both scopes start with 13px fonts and project overrides cannot mask device typography", () => {
  using db = new Database(":memory:");
  const prefs = preferenceStore(db, builtin);
  for (const scope of ["device", "project"] as const) {
    expect(resolvePreferences(prefs.read("A"), scope)).toMatchObject({ fontSize: 13, chatFontSize: 13 });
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
  expect(binding(effective, "settings")).toBe("Ctrl+K");
  expect(binding(effective, "newThread")).toBe("Alt+N");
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
  ).toEqual({ provider: "codex", model: "", effort: undefined, tabs: [], active: "" });
  const prefs = { ...defaults, claudeModel: "custom", effort: "medium" as const };
  expect(freshThreadDefaults(thread, prefs)).toMatchObject({ model: "custom", effort: "medium" });
});
test("setting search matches sections, descriptions and aliases and hides desktop-only actions", () => {
  expect(searchSettings("CODEX openai", false)[0].id).toBe("codexModel");
  expect(searchSettings("editor wrap", false)[0].id).toBe("wordWrap");
  expect(searchSettings("keyboard shortcut", false).length).toBeGreaterThan(1);
  expect(searchSettings("custom frontend", false)).toEqual([]);
  expect(searchSettings("custom frontend", true)[0].id).toBe("frontend");
});
