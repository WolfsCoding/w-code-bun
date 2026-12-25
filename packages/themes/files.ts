import { contrast, flatten, isDark, mix, parseColor, readable, textOn, toHex, type Rgb } from "./color";
import {
  ansiKeys,
  appearances,
  deriveColors,
  library,
  maxThemeCss,
  maxThemeName,
  roles,
  syntaxKeys,
  type Appearance,
  type Colors,
  type Palette,
  type Role,
  type ThemeEntry,
} from "./index";

export const maxThemeFile = 256 * 1024;
export type ImportedTheme = Omit<ThemeEntry, "id" | "cssOn">;
type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const hexOf = (value: unknown) => {
  const parsed = parseColor(value);
  return parsed && toHex(parsed);
};
function hexEntries<K extends string>(value: unknown, keys: readonly K[]) {
  const source = isRecord(value) ? value : {};
  const found = keys.flatMap((key) => {
    const hex = hexOf(source[key]);
    return hex ? [[key, hex] as const] : [];
  });
  return found.length ? (Object.fromEntries(found) as Partial<Record<K, string>>) : undefined;
}

// VS Code themes are JSON with comments and trailing commas. Strings are matched first so
// neither can start inside one. What never ends runs to the end, so no file takes long to read.
export function parseJsonc(source: string): unknown {
  const plain = source
    .replace(/^\uFEFF/, "")
    .replace(/("(?:\\[\s\S]|[^"\\])*(?:"|\\?$))|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, "$1")
    .replace(/("(?:\\[\s\S]|[^"\\])*(?:"|\\?$))|,(?=\s*[}\]])/g, "$1");
  try {
    return JSON.parse(plain);
  } catch {
    throw Error("That file is not valid JSON.");
  }
}

export function parseTheme(source: string, fileName = ""): ImportedTheme {
  if (source.length > maxThemeFile) throw Error("Theme files can be at most 256 KB.");
  const value = parseJsonc(source);
  if (!isRecord(value)) throw Error("A theme file must contain a JSON object.");
  const workbenchColors =
    isRecord(value.colors) && Object.keys(value.colors).some((key) => key.includes("."));
  if (value.version !== 1 && (workbenchColors || Array.isArray(value.tokenColors)))
    return { name: titleOf(fileName), ...parseVsCode(value) };
  return parseT3(value);
}

function titled(value: unknown) {
  const name = typeof value === "string" ? value.trim() : "";
  return name.slice(0, maxThemeName).trim();
}

// Many VS Code themes are named only by their extension and file.
export function titleOf(fileName: string) {
  const words = fileName
    .replace(/(-color-theme)?\.jsonc?$/i, "")
    .replace(/[-_\s]+/g, " ")
    .replace(/(^| )\p{Ll}/gu, (start) => start.toUpperCase());
  return titled(words) || "VS Code theme";
}

const generator = "W Code Bun";
function parseT3(value: Json): ImportedTheme {
  if (value.version !== 1 || !isRecord(value.colors))
    throw Error("That is not a T3 Code or VS Code theme file.");
  const name = titled(value.name);
  if (!name) throw Error("The theme file needs a name.");
  const { appearance } = value;
  if (appearance !== "light" && appearance !== "dark")
    throw Error('The theme file needs an appearance of "light" or "dark".');
  const read = (mode: Appearance, colors: Json): Palette => {
    const given = hexEntries(colors, roles);
    if (!given) throw Error("The theme file has no colors this app can use.");
    const seeds = mode === appearance ? value : {};
    const standard = library({}).find((theme) => theme.id === "t3-code")![mode]!.colors;
    const base = deriveColors(
      given.canvas ?? hexOf(seeds.canvas) ?? standard.canvas,
      given.accent ?? hexOf(seeds.accent) ?? standard.accent,
    );
    const complete: Colors = { ...base, ...given };
    complete.canvas = complete.canvas.slice(0, 7);
    // T3 Code paints its frame like the canvas. Here that would hide the pane edges.
    if (value.generator !== generator && (!given.chrome || given.chrome === given.canvas))
      complete.chrome = complete.sidebar;
    const styles = isRecord(value.syntax) ? value.syntax[mode] : undefined;
    const syntax = isRecord(styles)
      ? hexEntries(
          Object.fromEntries(
            Object.entries(styles).map(([key, style]) => [key, isRecord(style) ? style.color : ""]),
          ),
          syntaxKeys,
        )
      : undefined;
    const ansi = hexEntries(isRecord(value.ansi) ? value.ansi[mode] : undefined, ansiKeys);
    return { colors: complete, ...(syntax && { syntax }), ...(ansi && { ansi }) };
  };
  const other = appearance === "light" ? "dark" : "light";
  const variant = isRecord(value.variants) ? value.variants[other] : undefined;
  const css = typeof value.css === "string" ? value.css.trim() : "";
  if (css.length > maxThemeCss) throw Error("The CSS of a theme can be at most 64 KB.");
  return {
    name,
    [appearance]: read(appearance, value.colors),
    ...(isRecord(variant) && { [other]: read(other, variant) }),
    ...(css && { css }),
  };
}

export function serializeTheme(theme: ThemeEntry) {
  const appearance = theme.light ? "light" : "dark";
  const { colors } = theme[appearance]!;
  const other = appearance === "light" && theme.dark;
  const perMode = <T>(pick: (palette: Palette) => T | undefined) => {
    const found = appearances.flatMap((mode) => {
      const part = theme[mode] && pick(theme[mode]);
      return part ? [[mode, part] as const] : [];
    });
    return found.length ? Object.fromEntries(found) : undefined;
  };
  return (
    JSON.stringify(
      {
        version: 1,
        generator,
        name: theme.name,
        appearance,
        // T3 Code fills the roles this app does not use from these two.
        canvas: colors.canvas,
        accent: colors.accent,
        colors,
        ...(other && { variants: { dark: other.colors } }),
        syntax: perMode(
          (palette) =>
            palette.syntax &&
            Object.fromEntries(Object.entries(palette.syntax).map(([key, color]) => [key, { color }])),
        ),
        ansi: perMode((palette) => palette.ansi),
        css: theme.css,
      },
      null,
      2,
    ) + "\n"
  );
}

// TextMate scopes that stand for each syntax key, tried in order.
const scopes: Partial<Record<(typeof syntaxKeys)[number], string[]>> = {
  comment: ["comment"],
  string: ["string"],
  number: ["constant.numeric"],
  boolean: ["constant.language.boolean", "constant.language"],
  constant: ["variable.other.constant", "constant"],
  keyword: ["keyword.control", "keyword", "storage"],
  "keyword.declaration": ["storage.type", "storage", "keyword"],
  operator: ["keyword.operator"],
  function: ["entity.name.function", "support.function"],
  type: ["entity.name.type", "entity.name.class", "support.type", "support.class"],
  variable: ["variable.other.readwrite", "variable"],
  "variable.parameter": ["variable.parameter"],
  property: ["support.type.property-name", "variable.other.property"],
  tag: ["entity.name.tag"],
};
function tokenColors(value: unknown, canvas: Rgb) {
  const rules = (Array.isArray(value) ? value : []).flatMap((rule: unknown) => {
    if (!isRecord(rule) || !isRecord(rule.settings)) return [];
    const color = parseColor(rule.settings.foreground);
    const listed = typeof rule.scope === "string" ? rule.scope.split(",") : [rule.scope].flat();
    // Tokens here carry no parent scopes, so descendant selectors never match.
    const selectors = listed.flatMap((scope) =>
      typeof scope === "string" && /^\w[\w.-]*$/.test(scope.trim()) ? [scope.trim()] : [],
    );
    return color ? [{ selectors, hex: toHex(flatten(color, canvas)) }] : [];
  });
  // The longest matching selector wins, then the later rule.
  const lookup = (scope: string) => {
    let best: { hex: string; depth: number } | undefined;
    for (const { selectors, hex } of rules)
      for (const selector of selectors) {
        const depth = selector.split(".").length;
        if (scope !== selector && !scope.startsWith(selector + ".")) continue;
        if (!best || depth >= best.depth) best = { hex, depth };
      }
    return best?.hex;
  };
  return Object.fromEntries(
    Object.entries(scopes).flatMap(([key, names]) => {
      const hex = names.map(lookup).find(Boolean);
      return hex ? [[key, hex]] : [];
    }),
  );
}

// Adapted from T3 Code apps/web/src/vscodeThemeImport.ts.
export function parseVsCode(value: Json): Pick<ThemeEntry, Appearance> & { name?: string } {
  const source = isRecord(value.colors) ? value.colors : {};
  const over = (base: Rgb, ...keys: string[]) => {
    for (const key of keys) {
      const color = parseColor(source[key]);
      if (color) return flatten(color, base);
    }
  };
  const background = parseColor(source["editor.background"]);
  if (!background) throw Error('That VS Code theme has no "editor.background" color to build on.');
  const canvas = { ...background, a: 1 };
  const type = typeof value.type === "string" ? value.type.toLowerCase() : "";
  const appearance: Appearance = /light/.test(type)
    ? "light"
    : /dark|black/.test(type) || isDark(canvas)
      ? "dark"
      : "light";
  const apart = (color: Rgb, other: Rgb) => contrast(color, other) >= 1.1;
  const accent =
    [
      "button.background",
      "focusBorder",
      "textLink.foreground",
      "activityBarBadge.background",
      "progressBar.background",
      "badge.background",
    ]
      .map((key) => over(canvas, key))
      .find((color) => color && apart(color, canvas)) ??
    parseColor(library({}).find((theme) => theme.id === "t3-code")![appearance]!.colors.accent)!;
  // Mute the accent first so surfaces the theme leaves out stay close to its background.
  const derived = deriveColors(toHex(canvas), toHex(mix(canvas, accent, 0.2)));
  const fallback = (role: Role) => parseColor(derived[role])!;
  const legible = (surface: Rgb, role: Role, ...keys: string[]) => {
    const color = [over(surface, ...keys), fallback(role)].find(
      (candidate) => candidate && contrast(candidate, surface) >= 4.5,
    );
    return color ?? textOn(surface);
  };

  const text = legible(canvas, "text", "editor.foreground", "foreground");
  const sidebar = over(canvas, "sideBar.background", "activityBar.background") ?? fallback("sidebar");
  const sidebarText = legible(sidebar, "sidebarForeground", "sideBar.foreground", "foreground");
  const terminal = over(canvas, "terminal.background", "panel.background") ?? canvas;
  // Strong selections expect their own text color, which rows here do not switch to.
  const selection = (base: Rgb, ink: Rgb, role: Role, ...keys: string[]) => {
    const color = over(base, ...keys);
    if (!color || !apart(color, base)) return fallback(role);
    let amount = 1;
    while (amount > 0.1 && contrast(ink, mix(base, color, amount)) < 4.5) amount -= 0.1;
    return mix(base, color, amount);
  };
  const raised =
    over(canvas, "input.background", "editorWidget.background", "dropdown.background") ??
    fallback("surfaceRaised");
  const bubble = apart(raised, canvas) ? raised : fallback("messageSurface");
  const focus = over(canvas, "textLink.foreground", "focusBorder") ?? accent;
  const accentText = over(accent, "button.foreground");
  const accentForeground = accentText && contrast(accentText, accent) >= 3 ? accentText : textOn(accent);
  const hover = over(accent, "button.hoverBackground") ?? mix(accent, textOn(accent), 0.12);
  const row = ["list.activeSelectionBackground", "list.inactiveSelectionBackground"];

  const colors: Partial<Record<Role, Rgb>> = {
    canvas,
    chrome: over(canvas, "titleBar.activeBackground", "activityBar.background") ?? sidebar,
    surface: raised,
    surfaceRaised: raised,
    surfaceOverlay:
      over(canvas, "menu.background", "quickInput.background", "dropdown.background") ??
      fallback("surfaceOverlay"),
    text,
    textMuted: legible(canvas, "textMuted", "descriptionForeground"),
    placeholder: legible(raised, "placeholder", "input.placeholderForeground"),
    border:
      over(canvas, "panel.border", "editorGroup.border", "sideBar.border", "contrastBorder") ??
      fallback("border"),
    input: over(canvas, "input.border", "dropdown.border") ?? fallback("input"),
    focus: apart(focus, canvas) ? focus : accent,
    accent,
    accentForeground,
    accentSurface: selection(canvas, text, "accentSurface", ...row),
    toolbarControlHover: selection(canvas, text, "toolbarControlHover", "list.hoverBackground"),
    messageSurface: bubble,
    messageForeground: legible(bubble, "messageForeground", "input.foreground", "foreground"),
    messageAction: accent,
    messageActionForeground: accentForeground,
    messageActionHover: hover,
    codeBackground: over(canvas, "textCodeBlock.background") ?? fallback("codeBackground"),
    sidebar,
    sidebarForeground: sidebarText,
    sidebarMutedForeground: legible(sidebar, "sidebarMutedForeground", "descriptionForeground"),
    sidebarRowHover: selection(sidebar, sidebarText, "sidebarRowHover", "list.hoverBackground"),
    sidebarRowActive: selection(sidebar, sidebarText, "sidebarRowActive", ...row),
    errorForeground: readable(
      over(canvas, "editorError.foreground", "errorForeground") ?? fallback("errorForeground"),
      canvas,
      4.5,
    ),
    warningForeground: readable(
      over(canvas, "editorWarning.foreground") ?? fallback("warningForeground"),
      canvas,
      4.5,
    ),
    terminalBackground: terminal,
    terminalForeground: legible(terminal, "terminalForeground", "terminal.foreground"),
    terminalCursor: over(terminal, "terminalCursor.foreground", "editorCursor.foreground") ?? accent,
    // Match and selection fills sit under text, so the theme's transparency stays.
    searchMatchBackground: parseColor(source["editor.findMatchHighlightBackground"]) ?? undefined,
    searchMatchActiveBackground: parseColor(source["editor.findMatchBackground"]) ?? undefined,
    terminalSelection:
      parseColor(source["terminal.selectionBackground"]) ??
      parseColor(source["editor.selectionBackground"]) ??
      undefined,
  };
  const syntax = {
    ...tokenColors(value.tokenColors, canvas),
    ...hexEntries(
      {
        "bracket.1": source["editorBracketHighlight.foreground1"],
        "bracket.2": source["editorBracketHighlight.foreground2"],
        "bracket.3": source["editorBracketHighlight.foreground3"],
      },
      syntaxKeys,
    ),
  };
  const ansi = hexEntries(
    Object.fromEntries(
      ansiKeys.map((key) => [key, source["terminal.ansi" + key[0].toUpperCase() + key.slice(1)]]),
    ),
    ansiKeys,
  );
  const palette: Palette = {
    colors: Object.fromEntries(
      roles.map((role) => [role, colors[role] ? toHex(colors[role]) : derived[role]]),
    ) as Colors,
    ...(Object.keys(syntax).length && { syntax: { ...syntax, foreground: toHex(text) } }),
    ...(ansi && { ansi }),
  };
  const name = titled(value.displayName) || titled(value.name);
  return { ...(name && { name }), [appearance]: palette };
}
