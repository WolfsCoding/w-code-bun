import { expect, test } from "bun:test";
import {
  commandIds,
  commands,
  conflicts,
  match,
  normalKey,
  pressed,
  validBindings,
  type Bindings,
  type KeyContext,
  type Press,
} from "./keymap";
import { parseWhen, whenText } from "./when";

// A browser event has its fields on the prototype.
const press = (key: string, code = "", mods = "Ctrl"): Press =>
  Object.create({
    key,
    code,
    ctrlKey: mods.includes("Ctrl"),
    altKey: mods.includes("Alt"),
    shiftKey: mods.includes("Shift"),
    metaKey: false,
  } satisfies Press);
const run = (bindings: Bindings, event: Press, context: KeyContext = {}, prefix?: string) =>
  match(bindings, pressed(event), context, prefix);
const text: KeyContext = { inputFocus: true, editorTextFocus: true, editorFocus: true };
const shell: KeyContext = { inputFocus: true, terminalFocus: true };

test("every starting shortcut can be written and no two of them can run at once", () => {
  for (const id of commandIds)
    for (const rule of commands[id].rules) {
      expect(normalKey(rule.key)).toBeString();
      expect(rule.when === undefined || !!parseWhen(rule.when)).toBeTrue();
      expect([id, conflicts({}, id, rule)]).toEqual([id, []]);
    }
});

test("focus decides what a shared shortcut runs", () => {
  expect(run({}, press("z"))).toEqual({ command: "undoThread" });
  expect(run({}, press("z"), text)).toEqual({ command: "undo" });
  expect(run({}, press("d"), text)).toEqual({ command: "selectNext" });
  expect(run({}, press("d"), shell)).toEqual({ command: "splitTerminalRight" });
  expect(run({}, press("c"), shell)).toBeUndefined();
  expect(run({}, press("f"), shell)).toBeUndefined();
  expect(run({}, press("f"), { ...shell, isMac: true })).toEqual({ command: "findTerminal" });
  expect(run({}, press("c"), { ...shell, terminalSelection: true })).toEqual({
    command: "copyTerminal",
  });
  expect(run({}, press("p"), shell)).toBeUndefined();
});

test("Escape stops a running agent, but not from a field that holds text", () => {
  const escape = press("Escape", "", "");
  const composer = { inputFocus: true, composerFocus: true, threadRunning: true };
  expect(run({}, escape, { threadRunning: true })).toEqual({ command: "stopThread" });
  expect(run({}, escape, { ...composer, composerEmpty: true })).toEqual({ command: "stopThread" });
  expect(run({}, escape, composer)).toBeUndefined();
  expect(run({}, escape, { ...shell, threadRunning: true })).toBeUndefined();
  expect(run({}, escape)).toBeUndefined();
});

test("comma and period are found by their place where Shift types something else", () => {
  expect(run({}, press(";", "Comma", "Ctrl+Shift"))).toEqual({ command: "effortDown" });
  expect(run({}, press(":", "Period", "Ctrl+Shift"))).toEqual({ command: "effortUp" });
  expect(run({}, press("<", "Comma", "Ctrl+Shift"))).toEqual({ command: "effortDown" });
});

test("a changed shortcut replaces the starting one, and the last change wins", () => {
  const bindings: Bindings = { cut: [{ key: "Ctrl+B" }], copy: [{ key: "Ctrl+B", when: "inputFocus" }] };
  expect(run(bindings, press("x"))).toBeUndefined();
  expect(run(bindings, press("b"))).toEqual({ command: "cut" });
  expect(run(bindings, press("b"), text)).toEqual({ command: "copy" });
  expect(run({ save: "" }, press("s"))).toBeUndefined();
  expect(run({ save: "Ctrl+E" }, press("e"), shell)).toBeUndefined();
});

test("two-part shortcuts wait for their second key", () => {
  expect(run({}, press("k"), text)).toEqual({ prefix: "Ctrl+k" });
  expect(run({}, press("i"), text, "Ctrl+k")).toEqual({ command: "showHover" });
  expect(run({}, press("s"), text, "Ctrl+k")).toBeUndefined();
  expect(run({}, press("k"))).toEqual({ command: "palette" });
});

test("the browser preview obeys remaps, including shifted plus and separate find shortcuts", () => {
  const preview = { previewFocus: true, previewOpen: true };
  expect(run({}, press("f"), preview)).toEqual({ command: "previewFind" });
  expect(run({}, press("f"), text)).toEqual({ command: "find" });
  expect(run({}, press("+", "Equal", "Ctrl+Shift"), preview)).toEqual({ command: "previewZoomIn" });
  expect(run({ previewFocusUrl: "Alt+E" }, press("l"), preview)).toBeUndefined();
  expect(run({ previewFocusUrl: "Alt+E" }, press("e", "", "Alt"), preview)).toEqual({
    command: "previewFocusUrl",
  });
  expect(run({ previewFocusUrl: "Alt+E" }, press("e", "", "Alt"), text)).toBeUndefined();
});

test("layouts that move or shift punctuation reach the same shortcuts", () => {
  expect(run({}, press("{", "BracketLeft", "Ctrl+Shift"))).toEqual({ command: "previousThread" });
  expect(run({}, press("Ü", "BracketLeft", "Ctrl+Shift"))).toEqual({ command: "previousThread" });
  expect(run({}, press("Dead", "Backquote"))).toEqual({ command: "terminal" });
  expect(run({}, press("/", "Digit7", "Ctrl+Shift"), text)).toEqual({ command: "comment" });
  // German Ctrl++ and Ctrl+- sit where the US layout has brackets and a slash.
  expect(run({}, press("+", "BracketRight"))).toBeUndefined();
  expect(run({}, press("-", "Slash"), text)).toBeUndefined();
});

test("a layout without Latin letters reaches the shortcuts by the place of the key", () => {
  expect(run({}, press("а", "KeyF", "Ctrl"))).toEqual(run({}, press("f")));
  expect(run({}, press("л", "KeyK", "Ctrl"))).toEqual({ command: "palette" });
  // AZERTY types "z" where the US layout has "w".
  expect(run({}, press("z", "KeyW", "Ctrl"))).toEqual({ command: "undoThread" });
});

test("plain keys are left to text fields", () => {
  const bindings: Bindings = { settings: [{ key: "S" }, { key: "F4" }] };
  expect(run(bindings, press("s", "", ""))).toEqual({ command: "settings" });
  expect(run(bindings, press("s", "", ""), text)).toBeUndefined();
  expect(run(bindings, press("F4", "", ""), text)).toEqual({ command: "settings" });
});

test("conditions keep their grouping when they are written back", () => {
  for (const when of [
    "(terminalFocus || !inputFocus) && isMac",
    "!(isMac && isDesktop) || threadOpen",
    "!!isMac",
  ])
    expect(whenText(parseWhen(when)!)).toBe(when);
  for (const when of ["", "a &&", "(a", "a b", "a == 1", "!"]) expect(parseWhen(when)).toBeUndefined();
});

test("a conflict needs conditions that can hold together", () => {
  expect(conflicts({}, "palette", { key: "Ctrl+D", when: "terminalFocus" })).toEqual([
    "splitTerminalRight",
  ]);
  expect(conflicts({}, "palette", { key: "Ctrl+D" })).toEqual(["selectNext", "splitTerminalRight"]);
});

test("only shortcuts and conditions that can be read are stored", () => {
  expect(
    validBindings({ copy: [{ key: "Ctrl+K C", when: "inputFocus" }], save: "Ctrl+E", cut: [] }),
  ).toBeTrue();
  for (const value of [
    { bogus: [] },
    { copy: [{ key: "Ctrl+" }] },
    { copy: [{ key: "Ctrl+C", when: "a &&" }] },
    { copy: [{ key: "Ctrl+C", extra: 1 }] },
    { copy: [null] },
    [],
  ])
    expect(validBindings(value)).toBeFalse();
});
