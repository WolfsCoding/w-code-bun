import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { preferenceStore } from "@w-code/server/system/preferences";
import { applies, pages, searchSettings } from "@w-code/web/settings/catalog";
import { defaults, resolvePreferences } from ".";

test("General keeps the desktop-only actions out of web settings and search", () => {
  const web = { scope: "device" as const, preferences: defaults, desktop: false, mac: false };
  const desktop = { ...web, desktop: true };
  const groups = pages.General!;
  expect(groups.map((group) => group.title)).toEqual([
    "Notifications",
    "Sidebar",
    "Confirmations",
    "Display",
    "Privacy & telemetry",
  ]);
  const fields = groups.flatMap((group) => group.fields);
  expect(fields.filter((field) => applies(field, web))).toHaveLength(14);
  expect(fields.filter((field) => applies(field, desktop))).toHaveLength(16);
  expect(searchSettings("language", desktop)).toEqual([]);
  for (const q of ["Quit shortcut", "W Connect join requests"]) {
    expect(searchSettings(q, web)).toEqual([]);
    expect(searchSettings(q, desktop)[0].page).toBe("General");
  }
  expect(searchSettings("quota percent", web)[0].id).toBe("usageLimitsShowUsed");
  expect(searchSettings("privacy tracking", web).map((row) => row.id)).toContain("telemetryTier");
});

test("General preferences persist per device and reject unknown modes", () => {
  using db = new Database(":memory:");
  const prefs = preferenceStore(db, (root) => root);
  expect(resolvePreferences(prefs.read())).toMatchObject({
    confirmQuit: "hold",
    usageLimitsShowUsed: false,
    hostRequestNotificationsEnabled: true,
    telemetryTier: "off",
  });
  const changes = {
    confirmQuit: "double-click",
    usageLimitsShowUsed: true,
    hostRequestNotificationsEnabled: false,
    telemetryTier: "minimal",
  } as const;
  prefs.update("device", changes);
  expect(resolvePreferences(preferenceStore(db, (root) => root).read())).toMatchObject(changes);
  expect(() => prefs.update("project", changes, "A")).toThrow();
  for (const key of Object.keys(changes))
    expect(() => prefs.update("device", { [key]: "unknown" })).toThrow();
});
