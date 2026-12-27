import { expect, test } from "bun:test";
import { chordKeys, shortcutText } from "./shortcut";

test.each([
  ["Control+Shift+E", ["Ctrl", "Shift", "E"]],
  ["Ctrl++", ["Ctrl", "+"]],
  ["Ctrl+-", ["Ctrl", "-"]],
  ["Escape", ["Esc"]],
])("%s has its own badge for each key", (chord, keys) => {
  expect(chordKeys(chord)).toEqual(keys);
});

test.each([
  ["Control+Shift+E", "Ctrl+Shift+E"],
  ["Ctrl+Alt+Shift+P", "Ctrl+Alt+Shift+P"],
  ["Ctrl+N", "Ctrl+N"],
  ["Control+ArrowUp", "Ctrl+↑"],
  ["Ctrl++", "Ctrl++"],
  ["Escape", "Esc"],
  ["F2", "F2"],
])("%s reads %s", (keys, text) => {
  expect(shortcutText(keys)).toBe(text);
});
