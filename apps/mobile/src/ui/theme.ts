import { Platform } from "react-native";

// The workbench's W Midnight, from apps/workbench/style.css.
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
export const mono = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "Consolas, monospace",
});
/** The smallest a finger hits well. */
export const TOUCH = 46;
