import type { ITheme } from "@xterm/xterm";
import type { CSSProperties } from "react";
import type { Theme } from "../../../packages/protocol";
import { roles, type AnsiKey, type Look, type Palette, type SyntaxKey } from "../../../packages/themes";
import {
  contrast,
  flatten,
  isDark,
  mix,
  parseColor,
  readable,
  textOn,
  toHex,
} from "../../../packages/themes/color";
import "./palette.css";

// Editor token kinds, the theme keys that color them, and the dark and light editor defaults.
const tokens: [kind: string, keys: SyntaxKey[], dark: string, light: string][] = [
  ["keyword", ["keyword.declaration", "keyword"], "#ff7b72", "#cf222e"],
  ["flow", ["keyword"], "#c586c0", "#af00db"],
  ["operator", ["operator"], "#d4d4d4", "#cf222e"],
  ["function", ["function"], "#d2a8ff", "#8250df"],
  ["type", ["constant", "boolean"], "#79c0ff", "#0550ae"],
  ["named", ["type"], "#4ec9b0", "#267f99"],
  ["variable", ["variable.parameter", "variable"], "#ffa657", "#953800"],
  ["string", ["string"], "#a5d6ff", "#0a3069"],
  ["comment", ["comment"], "#8b949e", "#6e7781"],
  ["tag", ["tag", "property"], "#7ee787", "#116329"],
  ["id", ["variable"], "#c9d1d9", "#24292f"],
  ["numeric", ["number"], "#b5cea8", "#0550ae"],
];
const brackets: [SyntaxKey, string, string][] = [
  ["bracket.1", "#ffd700", "#0431fa"],
  ["bracket.2", "#da70d6", "#319331"],
  ["bracket.3", "#179fff", "#179fff"],
];

const hex = (value: string) => parseColor(value)!;

function syntaxVars({ colors, syntax }: Palette): [string, string][] {
  const canvas = hex(colors.canvas);
  const dark = isDark(canvas);
  const legible = (color: string) => toHex(readable(hex(color), canvas, 3));
  return [
    ["we-fg", syntax?.foreground ?? colors.text],
    ...tokens.map(([kind, keys, onDark, onLight]): [string, string] => {
      const key = keys.find((key) => syntax?.[key]);
      // Like VS Code, code a theme does not mention takes its plain text color.
      const plain = syntax && (syntax.foreground ?? colors.text);
      return ["we-" + kind, (key && syntax?.[key]) || plain || legible(dark ? onDark : onLight)];
    }),
    ...brackets.map(([key, onDark, onLight], index): [string, string] => [
      "we-bracket" + index,
      syntax?.[key] ?? legible(dark ? onDark : onLight),
    ]),
  ];
}

const softened = (color: string) => (hex(color).a < 1 ? color : toHex({ ...hex(color), a: 0.55 }));

// palette.css maps these onto the workbench, chat, settings, editor and diff tokens.
export function paletteVars(look: Look): CSSProperties {
  const { palette } = look;
  if (!palette) return ansiVars(look);
  const { colors } = palette;
  const canvas = hex(colors.canvas);
  const frame = flatten(hex(colors.chrome), canvas);
  const dark = isDark(canvas);
  const label = hex(colors.accentForeground);
  const vars: [string, string][] = [
    ...roles.map((role): [string, string] => [role, colors[role]]),
    ...syntaxVars(palette),
    // Away from the label's color, so a hovered button is never harder to read.
    ["accent-hover", toHex(mix(flatten(hex(colors.accent), canvas), textOn(label), 0.12))],
    ["link", toHex(readable(hex(colors.focus), canvas, 4.5))],
    ["link-foreground", isDark(hex(colors.focus)) ? "#ffffff" : "#101c2b"],
    ["positive", toHex(readable(hex(dark ? "#82d6ae" : "#227344"), canvas, 4.5))],
    ["match", softened(colors.searchMatchBackground)],
    ["match-current", softened(colors.searchMatchActiveBackground)],
    // Panes need an outline only where the frame does not set them apart.
    ["pane-edge", contrast(frame, canvas) < 1.15 ? colors.border : "transparent"],
  ];
  return {
    ...Object.fromEntries(vars.map(([name, value]) => ["--t-" + name, value])),
    ...ansiVars(look),
  };
}

type Ansi = Record<AnsiKey, string>;
// W Code theme-defaults/themes/wc-midnight.json
const darkAnsi: Ansi = {
  black: "#111318",
  blue: "#75aaff",
  cyan: "#66ccd7",
  green: "#69c994",
  magenta: "#c396ef",
  red: "#f47c7c",
  white: "#cbd0db",
  yellow: "#eab968",
  brightBlack: "#858c9c",
  brightBlue: "#a0c6ff",
  brightCyan: "#9ce9ef",
  brightGreen: "#99e5b5",
  brightMagenta: "#dcb8ff",
  brightRed: "#ffa3a0",
  brightWhite: "#f4f6fa",
  brightYellow: "#ffdb94",
};
const midnight: ITheme = {
  ...darkAnsi,
  background: "#191a1c",
  foreground: "#dfe1e5",
  cursor: "#ffffff",
  cursorAccent: "#191a1c",
  selectionBackground: "#4068a680",
  selectionInactiveBackground: "#43516b80",
};
// xterm supplies the ANSI colors this leaves out.
const lightAnsi: Partial<Ansi> = {
  brightWhite: "#383838",
  brightYellow: "#8a5a00",
  brightGreen: "#157743",
  brightCyan: "#006978",
};
const terminals: Record<Theme, ITheme> = {
  midnight,
  dark: { ...midnight, background: "#121314", foreground: "#bfbfbf" },
  light: {
    ...lightAnsi,
    background: "#ffffff",
    foreground: "#262626",
    cursor: "#262626",
    cursorAccent: "#ffffff",
    selectionBackground: "#2674b74d",
  },
};
export function terminalTheme({ base, palette }: Look): ITheme {
  if (!palette) return terminals[base];
  const { colors, ansi } = palette;
  const background = flatten(hex(colors.terminalBackground), hex(colors.canvas));
  return {
    ...(isDark(background) ? darkAnsi : lightAnsi),
    ...ansi,
    background: toHex(background),
    foreground: colors.terminalForeground,
    cursor: colors.terminalCursor,
    cursorAccent: toHex(background),
    selectionBackground: softened(colors.terminalSelection),
  };
}
// The sixteen colors in the order of their numbers, with the ones xterm supplies.
const numbered: [AnsiKey, string][] = [
  ["black", "#2e3436"],
  ["red", "#cc0000"],
  ["green", "#4e9a06"],
  ["yellow", "#c4a000"],
  ["blue", "#3465a4"],
  ["magenta", "#75507b"],
  ["cyan", "#06989a"],
  ["white", "#d3d7cf"],
  ["brightBlack", "#555753"],
  ["brightRed", "#ef2929"],
  ["brightGreen", "#8ae234"],
  ["brightYellow", "#fce94f"],
  ["brightBlue", "#729fcf"],
  ["brightMagenta", "#ad7fa8"],
  ["brightCyan", "#34e2e2"],
  ["brightWhite", "#eeeeec"],
];
/** The terminal's colors for output in the chat, where they have to be legible on its canvas. */
function ansiVars(look: Look): CSSProperties {
  const theme = terminalTheme(look);
  const canvas = hex(look.palette?.colors.canvas ?? theme.background!);
  return Object.fromEntries(
    numbered.map(([key, usual], i) => [
      "--ansi-" + i,
      toHex(readable(hex(theme[key] ?? usual), canvas, 4.5)),
    ]),
  );
}
