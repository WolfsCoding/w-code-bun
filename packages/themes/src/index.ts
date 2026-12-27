import type { Theme } from "@w-code/contracts";
import { builtIns } from "./builtin";
import {
  contrast,
  flatten,
  fromOklch,
  isDark,
  muted,
  parseColor,
  readable,
  textOn,
  toHex,
  toOklch,
  type Oklch,
  type Rgb,
} from "./color";

export type Appearance = "light" | "dark";
export const appearances = ["light", "dark"] as const;

// The T3 Code theme roles this workbench paints, under their T3 Code names.
export const roles = [
  "canvas",
  "chrome",
  "surface",
  "surfaceRaised",
  "surfaceOverlay",
  "text",
  "textMuted",
  "placeholder",
  "border",
  "input",
  "focus",
  "accent",
  "accentForeground",
  "accentSurface",
  "toolbarControlHover",
  "messageSurface",
  "messageForeground",
  "messageAction",
  "messageActionForeground",
  "messageActionHover",
  "codeBackground",
  "searchMatchBackground",
  "searchMatchActiveBackground",
  "errorForeground",
  "warningForeground",
  "sidebar",
  "sidebarForeground",
  "sidebarMutedForeground",
  "sidebarRowHover",
  "sidebarRowActive",
  "terminalBackground",
  "terminalForeground",
  "terminalCursor",
  "terminalSelection",
] as const;
export type Role = (typeof roles)[number];
export type Colors = Record<Role, string>;

export const syntaxKeys = [
  "foreground",
  "comment",
  "string",
  "number",
  "boolean",
  "constant",
  "keyword",
  "keyword.declaration",
  "operator",
  "function",
  "type",
  "variable",
  "variable.parameter",
  "property",
  "tag",
  "bracket.1",
  "bracket.2",
  "bracket.3",
] as const;
export type SyntaxKey = (typeof syntaxKeys)[number];

export const ansiKeys = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;
export type AnsiKey = (typeof ansiKeys)[number];

export type Palette = {
  colors: Colors;
  syntax?: Partial<Record<SyntaxKey, string>>;
  ansi?: Partial<Record<AnsiKey, string>>;
};
export type ThemeEntry = {
  id: string;
  name: string;
  /** The theme's own style sheet. It comes along in a theme file. */
  css?: string;
  /** The user saw this style sheet at work and kept it. A theme file cannot say so. */
  cssOn?: boolean;
  /** Open VSX variants installed together share a library card. */
  collection?: { id: string; name: string };
} & ({ light: Palette; dark?: Palette } | { light?: Palette; dark: Palette });
export type CustomThemes = Record<string, ThemeEntry>;
export type CustomThemePatch = Record<string, ThemeEntry | null>;

export const maxCustomThemes = 100;
export const maxThemeName = 48;
export const maxThemeCss = 64 * 1024;

// These three render from the workbench stylesheets. Their palettes feed previews and copies.
const native: Record<Theme, Appearance> = { midnight: "dark", light: "light", dark: "dark" };
const isNative = (id: string): id is Theme => Object.hasOwn(native, id);
export const defaultTheme = { light: "light", dark: "midnight" } as const;

const themeId = /^[a-z0-9][a-z0-9-]{0,47}$/;
const isReserved = (id: string) =>
  ["system", "t3-chat-dark", "t3-grove", "t3-ocean", "t3-ember", "t3-iris"].includes(id) ||
  builtIns.some((theme) => theme.id === id);
export const isThemeId = (id: unknown): id is string => typeof id === "string" && themeId.test(id);

export function library(custom: CustomThemes): ThemeEntry[] {
  return [...builtIns, ...Object.values(custom)];
}
export const modesOf = (theme: ThemeEntry) => appearances.filter((mode) => theme[mode]);

export type Look = { base: Theme; palette?: Palette };
export function paletteLook(palette: Palette): Look {
  return { base: isDark(parseColor(palette.colors.canvas)!) ? "dark" : "light", palette };
}
// A removed theme, or one without this appearance, falls back to the default.
export function themeFor(id: string, appearance: Appearance, custom: CustomThemes) {
  const themes = library(custom);
  return (
    themes.find((theme) => theme.id === id && theme[appearance]) ??
    themes.find((theme) => theme.id === defaultTheme[appearance])!
  );
}
export function resolveLook(id: string, appearance: Appearance, custom: CustomThemes): Look {
  const theme = themeFor(id, appearance, custom);
  if (isNative(theme.id)) return { base: theme.id };
  return paletteLook(theme[appearance]!);
}

export function mergeThemes(themes: CustomThemes, patch: CustomThemePatch): CustomThemes {
  return Object.fromEntries(
    Object.entries({ ...themes, ...patch }).filter(
      (entry): entry is [string, ThemeEntry] => entry[1] !== null,
    ),
  );
}

export function slug(name: string) {
  const id = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return id || "theme";
}
export function freeId(name: string, custom: CustomThemes) {
  const base = slug(name);
  const taken = (id: string) => isReserved(id) || Object.hasOwn(custom, id);
  let id = base;
  for (let copy = 2; taken(id); copy++) id = base + "-" + copy;
  return id;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isHex = (value: unknown) => typeof value === "string" && /^#[\da-f]{6}([\da-f]{2})?$/.test(value);
const onlyHex = (value: unknown, keys: readonly string[]) =>
  isRecord(value) && Object.entries(value).every(([key, color]) => keys.includes(key) && isHex(color));
function isPalette(value: unknown) {
  if (!isRecord(value) || !onlyHex(value.colors, roles)) return false;
  const { colors, syntax, ansi, ...rest } = value;
  return (
    Object.keys(colors as object).length === roles.length &&
    (syntax === undefined || onlyHex(syntax, syntaxKeys)) &&
    (ansi === undefined || onlyHex(ansi, ansiKeys)) &&
    !Object.keys(rest).length
  );
}
// Guards the stored copy. Every color must already be hex, so only `css` can carry CSS.
export function isCustomTheme(value: unknown): value is ThemeEntry {
  if (!isRecord(value)) return false;
  const { id, name, light, dark, css, cssOn, collection, ...rest } = value;
  return (
    isThemeId(id) &&
    !isReserved(id) &&
    typeof name === "string" &&
    !!name.trim() &&
    name.length <= maxThemeName &&
    (light !== undefined || dark !== undefined) &&
    [light, dark].every((palette) => palette === undefined || isPalette(palette)) &&
    (css === undefined || (typeof css === "string" && css.length <= maxThemeCss)) &&
    (cssOn === undefined || typeof cssOn === "boolean") &&
    (collection === undefined ||
      (isRecord(collection) &&
        Object.keys(collection).length === 2 &&
        typeof collection.id === "string" &&
        /^[\w$~+-]{1,200}\.[\w$~+-]{1,200}$/.test(collection.id) &&
        typeof collection.name === "string" &&
        collection.name.length > 0 &&
        collection.name.length <= 200)) &&
    !Object.keys(rest).length
  );
}

const status = {
  dark: { error: "#ff6467", warning: "#ffb900" },
  light: { error: "#c10007", warning: "#bb4d00" },
};
const color = (hex: string) => parseColor(hex)!;

// Ported from T3 Code's createVividThemeColors. The window frame takes the sidebar color.
export function deriveColors(background: string, accent: string): Colors {
  const canvas = { ...color(background), a: 1 };
  const strong = { ...color(accent), a: 1 };
  const [ground, hint] = [toOklch(canvas), toOklch(strong)];
  const dark = isDark(canvas);
  const h = hint.c < 0.02 ? ground.h : hint.h;
  const tint = Math.min(0.045, Math.max(0.008, hint.c * 0.22));
  const at = (distance: number, c = tint) =>
    fromOklch({
      l: Math.min(0.98, Math.max(0.05, ground.l + (dark ? distance : -distance))),
      c,
      h,
    });
  const toned = (distance: number, limit: number, share: number) =>
    at(distance, Math.min(limit, hint.c * share));
  const ink: Oklch = { l: dark ? 0.95 : 0.2, c: Math.min(0.035, hint.c * 0.25), h };
  const inkOn = (surface: Rgb, minimum = 4.6) => readable(fromOklch(ink), surface, minimum);
  const text = inkOn(canvas, 7);
  const faded = dark ? 5.082 : 4.705;
  const action: Oklch = {
    l: Math.min(0.85, Math.max(0.35, hint.l + (dark ? 0.06 : -0.02))),
    c: Math.max(hint.c * 0.9, 0.06),
    h: h + 50,
  };
  const sidebar = at(0.045, tint * 1.4);
  const raised = at(0.05);
  const message = toned(dark ? 0.16 : 0.1, 0.13, 0.6);
  const tone = status[dark ? "dark" : "light"];
  const palette: Record<Role, Rgb> = {
    canvas,
    chrome: sidebar,
    surface: at(0.015),
    surfaceRaised: raised,
    surfaceOverlay: at(0.075),
    text,
    textMuted: muted(text, canvas, faded),
    placeholder: muted(text, raised, 4.6),
    border: toned(dark ? 0.16 : 0.12, 0.07, 0.35),
    input: toned(dark ? 0.21 : 0.16, 0.08, 0.4),
    focus: strong,
    accent: strong,
    accentForeground: textOn(strong),
    accentSurface: toned(dark ? 0.13 : 0.08, 0.11, 0.55),
    toolbarControlHover: at(dark ? 0.14 : 0.09, tint * 1.6),
    messageSurface: message,
    messageForeground: inkOn(message),
    messageAction: fromOklch(action),
    messageActionForeground: textOn(fromOklch(action)),
    messageActionHover: fromOklch({ ...action, l: action.l + (dark ? 0.06 : -0.06) }),
    codeBackground: at(0.035, tint * 0.8),
    searchMatchBackground: toned(0.22, 0.12, 1),
    searchMatchActiveBackground: toned(0.4, 0.18, 1),
    errorForeground: readable(color(tone.error), canvas, 4.6),
    warningForeground: readable(color(tone.warning), canvas, 4.6),
    sidebar,
    sidebarForeground: inkOn(sidebar),
    sidebarMutedForeground: muted(text, sidebar, faded),
    sidebarRowHover: toned(dark ? 0.08 : 0.06, 0.08, 0.45),
    sidebarRowActive: toned(dark ? 0.12 : 0.09, 0.1, 0.55),
    terminalBackground: canvas,
    terminalForeground: text,
    terminalCursor: strong,
    terminalSelection: toned(dark ? 0.18 : 0.12, 0.12, 0.55),
  };
  return Object.fromEntries(roles.map((role) => [role, toHex(palette[role])])) as Colors;
}

// Whether background and accent still account for every other color.
export function isDerived({ colors }: Palette) {
  const derived = deriveColors(colors.canvas, colors.accent);
  return roles.every((role) => derived[role] === colors[role]);
}

export type RoleField = { role: Role; label: string };
export const roleGroups: { title: string; fields: RoleField[] }[] = [
  {
    title: "Foundation",
    fields: [
      { role: "canvas", label: "Background" },
      { role: "chrome", label: "Window frame" },
      { role: "surface", label: "Composer" },
      { role: "surfaceRaised", label: "Raised surface" },
      { role: "surfaceOverlay", label: "Menus" },
      { role: "text", label: "Text" },
      { role: "textMuted", label: "Muted text" },
      { role: "border", label: "Border" },
      { role: "input", label: "Input border" },
    ],
  },
  {
    title: "Brand & content",
    fields: [
      { role: "accent", label: "Accent" },
      { role: "focus", label: "Links and focus" },
      { role: "accentSurface", label: "Selection" },
      { role: "toolbarControlHover", label: "Hover" },
      { role: "messageSurface", label: "Message bubble" },
      { role: "codeBackground", label: "Code surface" },
    ],
  },
  {
    title: "Search",
    fields: [
      { role: "searchMatchBackground", label: "Search matches" },
      { role: "searchMatchActiveBackground", label: "Current match" },
    ],
  },
  {
    title: "Thread sidebar",
    fields: [
      { role: "sidebar", label: "Sidebar background" },
      { role: "sidebarMutedForeground", label: "Sidebar muted text" },
      { role: "sidebarRowHover", label: "Hovered thread" },
      { role: "sidebarRowActive", label: "Open thread" },
    ],
  },
  {
    title: "Terminal",
    fields: [
      { role: "terminalBackground", label: "Terminal background" },
      { role: "terminalCursor", label: "Terminal cursor" },
      { role: "terminalSelection", label: "Terminal selection" },
    ],
  },
  {
    title: "Status",
    fields: [
      { role: "errorForeground", label: "Error" },
      { role: "warningForeground", label: "Warning" },
    ],
  },
];

// Editing one field carries the roles that must stay legible with it.
export function editColor(colors: Colors, role: Role, value: string): Colors {
  const parsed = parseColor(value)!;
  const hex = toHex(role === "canvas" ? { ...parsed, a: 1 } : parsed);
  const solid = flatten(parsed, color(colors.canvas));
  const next: Colors = { ...colors, [role]: hex };
  switch (role) {
    case "accent":
      return { ...next, accentForeground: toHex(textOn(solid)) };
    case "textMuted":
      return { ...next, placeholder: hex };
    case "messageSurface":
      return { ...next, messageForeground: toHex(textOn(solid)) };
    case "sidebar":
      return { ...next, sidebarForeground: toHex(textOn(solid)) };
    case "terminalBackground":
      return { ...next, terminalForeground: toHex(textOn(solid)) };
    default:
      return next;
  }
}

// Code colors picked for a dark background are unreadable on a light one, and the reverse.
export function withColors(palette: Palette, colors: Colors): Palette {
  const kept =
    isDark(color(palette.colors.canvas)) === isDark(color(colors.canvas))
      ? palette
      : { colors: palette.colors };
  return { ...kept, colors };
}

export { contrast, isDark, parseColor, toHex };
