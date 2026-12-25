import { beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { deriveColors } from "@w-code/themes";
import type { Policy } from "@w-code/policy";
import { preferenceStore } from "../system/preferences";
import { asksFirst, type Caller } from "./agentServer";
import { themeTools } from "./themeTools";

let store: ReturnType<typeof preferenceStore>;
let told: number;
function start(policy?: Policy) {
  store = preferenceStore(new Database(":memory:"), (root) => root, undefined, policy);
  told = 0;
}
beforeEach(() => start());
const caller = { delegate: false } as Caller;
async function use(name: string, args: Record<string, unknown> = {}) {
  const tool = themeTools({ ...store, changed: () => void told++ }).find((item) => item.name === name)!;
  await tool.check?.(args, caller);
  return (await tool.run(args, caller, new AbortController().signal)) as Record<string, any>;
}
const file = (more: object = {}) =>
  JSON.stringify({
    ...{ version: 1, name: "Harbor", appearance: "dark", canvas: "#101820", accent: "#2f9bd8" },
    colors: { canvas: "#101820", accent: "#2f9bd8" },
    ...more,
  });

test("a theme from two colors is saved, complete and in use", async () => {
  const { current, before } = await use("set_theme", { theme: file(), mode: "dark" });
  expect(before.dark).toBe("midnight");
  expect(current).toEqual({ mode: "dark", light: "light", dark: "harbor" });
  expect(store.read().device.customThemes!.harbor.dark!.colors).toEqual(
    deriveColors("#101820", "#2f9bd8"),
  );
  expect(told).toBe(1);
  const read = await use("read_theme", { id: "harbor" });
  expect(read.themes.at(-1)).toEqual({
    ...{ id: "harbor", name: "Harbor", appearances: ["dark"], own: true },
  });
  // What the tool returns can be changed and sent back.
  const next = { ...read.file, name: "Harbor 2" };
  await use("set_theme", { id: "harbor", theme: JSON.stringify(next) });
  expect(Object.values(store.read().device.customThemes!).map((theme) => theme.name)).toEqual([
    "Harbor 2",
  ]);
});

test("a theme is used for the appearances it has, or for one of them", async () => {
  expect((await use("set_theme", { id: "ocean", use_for: "light" })).current).toMatchObject({
    light: "ocean",
    dark: "midnight",
  });
  expect((await use("set_theme", { id: "ocean" })).current).toMatchObject({
    light: "ocean",
    dark: "ocean",
  });
  expect((await use("set_theme", { mode: "system" })).current.mode).toBe("system");
});

test("a call that cannot work changes nothing", async () => {
  for (const [args, message] of [
    [{}, "Give id, theme or mode."],
    [{ id: "gone" }, "Unknown theme"],
    [{ id: "midnight", use_for: "light" }, "no light appearance"],
    [{ id: "midnight", theme: file() }, "Only the user's own themes"],
    [{ theme: "{" }, "not valid JSON"],
    [{ mode: "dark", use_for: "dark" }, "use_for needs"],
  ] as const)
    await expect(use("set_theme", args)).rejects.toThrow(message);
  expect(store.read().device).toEqual({});
  expect(told).toBe(0);
});

test("an agent cannot turn on a style sheet the user has not seen", async () => {
  const css = ".composer { border-radius: 0 }";
  const { note } = await use("set_theme", { theme: file({ css, cssOn: true }) });
  expect(note).toContain("Custom CSS");
  const saved = () => store.read().device.customThemes!.harbor;
  expect(saved()).toMatchObject({ css });
  expect(saved().cssOn).toBeUndefined();
  store.update("device", { customThemes: { harbor: { ...saved(), cssOn: true } } });
  await use("set_theme", { id: "harbor", theme: file({ css, accent: "#ff0000" }) });
  expect(saved().cssOn).toBe(true);
  await use("set_theme", { id: "harbor", theme: file({ css: "* { display: none }" }) });
  expect(saved().cssOn).toBeUndefined();
});

test("setting a theme follows the administrator, the mode of the thread and who asked", async () => {
  start({
    organization: "Northstar",
    settings: { darkTheme: { value: "midnight", locked: true } },
    limits: {},
  });
  await expect(use("set_theme", { theme: file() })).rejects.toThrow("Northstar manages this setting.");
  expect(store.read().device).toEqual({});
  const tool = themeTools({ ...store, changed() {} })[1];
  expect(tool.effect).toBe("app");
  expect(asksFirst("app", "approval-required")).toBe(true);
  expect(tool.offered!({ delegate: true } as Caller)).toBe(false);
});
