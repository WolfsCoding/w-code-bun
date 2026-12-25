import { Platform } from "react-native";

// The workbench's W Midnight, from apps/workbench/src/style.css.
export const color = {
  bg: "#191a1c",
  bar: "#26282c",
  raised: "#2b2d30",
  pressed: "#34363a",
  edge: "#393b40",
  inputEdge: "#43454a",
  fg: "#dfe1e5",
  muted: "#a8adbd",
  blue: "#75aaff",
  button: "#3574cc",
  negative: "#f38d92",
  positive: "#82d6ae",
  warning: "#eab968",
  added: "#1f3a2c",
  removed: "#45282b",
};
/** The terminal's first 16 colors, from apps/workbench/src/themes/palette.ts. */
export const ansi = [
  "#111318",
  "#f47c7c",
  "#69c994",
  "#eab968",
  "#75aaff",
  "#c396ef",
  "#66ccd7",
  "#cbd0db",
  "#858c9c",
  "#ffa3a0",
  "#99e5b5",
  "#ffdb94",
  "#a0c6ff",
  "#dcb8ff",
  "#9ce9ef",
  "#f4f6fa",
];
export const mono = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "Consolas, monospace",
});
/** The smallest a finger hits well. */
export const TOUCH = 46;
