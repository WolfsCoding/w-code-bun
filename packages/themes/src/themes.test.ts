import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { preferenceStore } from "@w-code/server/system/preferences";
import {
  appearances,
  contrast,
  deriveColors,
  editColor,
  freeId,
  isCustomTheme,
  isDerived,
  library,
  maxCustomThemes,
  parseColor,
  maxThemeCss,
  resolveLook,
  roles,
  withColors,
  type Colors,
  type ThemeEntry,
} from ".";
import { maxThemeFile, parseTheme, serializeTheme } from "./files";

const between = (a: string, b: string) => contrast(parseColor(a)!, parseColor(b)!);
function legible(colors: Colors) {
  expect(between(colors.text, colors.canvas)).toBeGreaterThanOrEqual(4.5);
  expect(between(colors.sidebarForeground, colors.sidebar)).toBeGreaterThanOrEqual(4.5);
  expect(between(colors.textMuted, colors.canvas)).toBeGreaterThanOrEqual(4.4);
}
const rosewood: ThemeEntry = {
  id: "rosewood",
  name: "Rosewood",
  light: { colors: deriveColors("#fff7f5", "#b03050") },
  dark: {
    colors: deriveColors("#1c1214", "#e0607c"),
    syntax: { keyword: "#ff8899", "bracket.1": "#ffcc00" },
    ansi: { red: "#ff5566" },
  },
};

test("two colors derive a readable palette on any background", () => {
  for (const background of ["#ffffff", "#000000", "#777777", "#1c2430", "#ffe9a8"])
    for (const accent of ["#ff0000", "#777777", "#ffffff", "#101010", "#4f46e5"])
      legible(deriveColors(background, accent));
});

test("library themes are complete, and only the three native looks render without a palette", () => {
  for (const theme of library({}))
    for (const mode of appearances) {
      if (!theme[mode]) continue;
      expect(Object.keys(theme[mode].colors).sort()).toEqual([...roles].sort());
      legible(theme[mode].colors);
      const look = resolveLook(theme.id, mode, {});
      expect(!look.palette).toBe(["midnight", "light", "dark"].includes(theme.id));
    }
  expect(resolveLook("dark", "dark", {})).toEqual({ base: "dark" });
});

test("a missing theme or half falls back to the default look", () => {
  expect(resolveLook("gone", "dark", {})).toEqual({ base: "midnight" });
  expect(resolveLook("midnight", "light", {})).toEqual({ base: "light" });
  expect(resolveLook("rosewood", "dark", { rosewood })).toEqual({
    base: "dark",
    palette: rosewood.dark!,
  });
});

test("exported themes import unchanged", () => {
  const { id, ...content } = rosewood;
  expect(parseTheme(serializeTheme(rosewood))).toEqual(content as typeof rosewood);
  const single = { name: "Night", dark: content.dark! };
  expect(parseTheme(serializeTheme({ id: "night", ...single }))).toEqual(single);
});

test("T3 Code files keep their colors and get the missing ones derived", () => {
  const theme = parseTheme(
    JSON.stringify({
      version: 1,
      name: "Kelp",
      appearance: "dark",
      colors: { canvas: "oklch(0.2 0.03 180)", accent: "rgb(20, 200, 160)", toolbar: "#123456" },
      variants: { light: { canvas: "#f4fffb", accent: "#0a7f66" } },
      css: "body { display: none }",
    }),
  );
  expect(theme.dark!.colors.accent).toBe("#14c8a0");
  expect(theme.light!.colors.canvas).toBe("#f4fffb");
  expect(Object.keys(theme.dark!.colors).sort()).toEqual([...roles].sort());
  expect(isCustomTheme({ ...theme, id: "kelp" })).toBeTrue();
});

test("VS Code themes import with comments, scopes, brackets and terminal colors", () => {
  const theme = parseTheme(`{
    // A "quoted" comment, with // slashes
    "name": "Harbor // Night",
    "type": "dark",
    "colors": {
      "editor.background": "#101820", "editor.foreground": "#d8e4ec",
      "sideBar.background": "#0c1218", "button.background": "#2f9bd8",
      "terminal.ansiRed": "#ff6b6b", "editorBracketHighlight.foreground1": "#ffd166",
    },
    "tokenColors": [
      { "scope": ["comment", "string.quoted"], "settings": { "foreground": "#7a8b99" } },
      { "scope": "keyword, storage.type", "settings": { "foreground": "#ff9e64" } },
      { "scope": "source.css keyword", "settings": { "foreground": "#000000" } },
      /* block */ { "scope": "entity.name.function", "settings": { "foreground": "#7dcfff" } },
    ],
  }`);
  expect(theme.name).toBe("Harbor // Night");
  expect(theme.light).toBeUndefined();
  const { colors, syntax, ansi } = theme.dark!;
  expect(colors).toMatchObject({ canvas: "#101820", sidebar: "#0c1218", accent: "#2f9bd8" });
  expect(syntax).toMatchObject({
    foreground: "#d8e4ec",
    comment: "#7a8b99",
    keyword: "#ff9e64",
    function: "#7dcfff",
    "bracket.1": "#ffd166",
  });
  expect(ansi).toEqual({ red: "#ff6b6b" });
  legible(colors);
  const unnamed = '{"colors":{"editor.background":"#272822"}}';
  expect(parseTheme(unnamed, "tomorrow-night-color-theme.json").name).toBe("Tomorrow Night");
  expect(parseTheme(unnamed).name).toBe("VS Code theme");
});

test("files that are not themes are refused with a reason", () => {
  expect(() => parseTheme("nope")).toThrow("not valid JSON");
  expect(() => parseTheme("[]")).toThrow("JSON object");
  expect(() => parseTheme('{"name":"x"}')).toThrow("not a T3 Code or VS Code theme");
  expect(() => parseTheme('{"tokenColors":[]}')).toThrow("editor.background");
  expect(() => parseTheme(" ".repeat(maxThemeFile + 1))).toThrow("256 KB");
});

test("editing a color keeps the text on it readable and leaves the rest alone", () => {
  const { colors } = rosewood.dark!;
  expect(isDerived(rosewood.dark!)).toBeTrue();
  const edited = editColor(colors, "accent", "#ffffff");
  expect(between(edited.accentForeground, "#ffffff")).toBeGreaterThan(4.5);
  expect({ ...edited, accent: colors.accent, accentForeground: colors.accentForeground }).toEqual(
    colors,
  );
  expect(isDerived({ colors: edited })).toBeFalse();
  expect(withColors(rosewood.dark!, edited).syntax).toEqual(rosewood.dark!.syntax);
  expect(withColors(rosewood.dark!, rosewood.light!.colors).syntax).toBeUndefined();
});

test("new IDs avoid built-in and saved themes", () => {
  expect(freeId("Rosewood", {})).toBe("rosewood");
  expect(freeId("Rosewood", { rosewood })).toBe("rosewood-2");
  expect(freeId("Ocean", {})).not.toBe("ocean");
  expect(freeId("日本", {})).toBe("theme");
});

test("windows save custom themes one by one, and the host refuses anything but plain colors and a style sheet", () => {
  using db = new Database(":memory:");
  const first = preferenceStore(db, (root) => root);
  const second = preferenceStore(db, (root) => root);
  const night: ThemeEntry = { id: "night", name: "Night", dark: rosewood.dark! };
  first.update("device", { customThemes: { rosewood }, lightTheme: "rosewood" });
  second.update("device", { customThemes: { night } });
  expect(Object.keys(first.read().device.customThemes!)).toEqual(["rosewood", "night"]);
  first.update("device", { customThemes: { rosewood: null } });
  expect(second.read().device.customThemes).toEqual({ night });

  const painted = { ...night.dark!.colors, canvas: "url(https://example.com)" };
  for (const theme of [
    { ...night, dark: { colors: painted } },
    { ...night, id: "other" },
    { ...night, script: "" },
    { ...night, css: ["a{}"] },
    { id: "night", name: "Night" },
  ])
    expect(() => first.update("device", { customThemes: { night: theme as ThemeEntry } })).toThrow(
      "Invalid preference",
    );
  expect(() => first.update("project", { customThemes: { night } })).toThrow();
  expect(isCustomTheme({ ...night, id: "ocean" })).toBeFalse();

  const many = Object.fromEntries(
    Array.from({ length: maxCustomThemes }, (_, i) => [`t${i}`, { ...night, id: `t${i}` }]),
  );
  expect(() => first.update("device", { customThemes: many })).toThrow("up to 100");
  expect(first.read().device.customThemes).toEqual({ night });
});

test("a theme file carries its CSS but not the user's consent to it", () => {
  const theme = { ...rosewood, css: ".composer { color: red; }", cssOn: true };
  expect(isCustomTheme(theme)).toBe(true);
  const text = serializeTheme(theme);
  expect(text).not.toContain("cssOn");
  const claimed = JSON.stringify({ ...JSON.parse(text), cssOn: true });
  const read = parseTheme(claimed);
  expect(read.css).toBe(theme.css);
  expect(read).not.toHaveProperty("cssOn");
  const big = "a".repeat(maxThemeCss + 1);
  expect(() => parseTheme(JSON.stringify({ ...JSON.parse(text), css: big }))).toThrow("64 KB");
  expect(isCustomTheme({ ...theme, css: big })).toBe(false);
  expect(isCustomTheme({ ...theme, css: 1 })).toBe(false);
});
