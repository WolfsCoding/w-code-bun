import { expect, test } from "bun:test";
import { commands, match, parseBindings, rulesOf } from "@w-code/preferences/keymap";
import { shownKey } from "@w-code/preferences/keys";
import { bindingRows, editBinding, filterBindings, previewRules } from "./keybindings.logic";

test("unassigning a default keeps the other default, its hint and the original condition", () => {
  const [first, second] = commands.newThread.rules;
  const disabled = editBinding({}, "newThread", 0, { key: first.key, when: "false" });
  const rows = bindingRows(disabled).filter((row) => row.id === "newThread");
  expect(rows[0]).toMatchObject({ source: "Custom", unassigned: true, original: first });
  expect(rows[1]).toMatchObject({ source: "Default", rule: second });
  expect(shownKey("newThread", disabled)).toBe(second.key);
  expect(match(disabled, ["Ctrl+n"], {})).toBeUndefined();
  expect(editBinding(disabled, "newThread", 0, rows[0].original)).toEqual({});
});

test("replacing, resetting and removing individual rows keeps unrelated shortcuts", () => {
  const extra = { key: "Alt+N" };
  const existing = editBinding({}, "newThread", undefined, extra);
  const modified = editBinding(existing, "newThread", 1, { key: "Ctrl+F10" });
  const rows = bindingRows(modified).filter((row) => row.id === "newThread");
  expect(rows[1].original).toEqual(commands.newThread.rules[1]);
  expect(rows[2].original).toBeUndefined();
  expect(editBinding(modified, "newThread", 1, rows[1].original)).toEqual(existing);
  expect(editBinding(existing, "newThread", 2)).toEqual({});
  expect(editBinding(existing, "newThread", undefined, extra)).toEqual(existing);
  expect(rulesOf(editBinding(existing, "newThread", 0), "newThread")).toEqual([
    commands.newThread.rules[1],
    extra,
  ]);
});

test("search covers aliases, ids, conditions, labels, accents and literal plus", () => {
  const rows = bindingRows({
    nextTurn: [{ key: "Ctrl++" }],
    sidebar: [{ key: "Ctrl+B", when: "false" }],
  });
  const ids = (q: string) => filterBindings(rows, q).map((row) => row.id);
  for (const query of ["strg+x", "Control+X", "⌘X", "mod+x", "X ctrl"])
    expect(ids(query)).toContain("cut");
  expect(ids("+")).toEqual(["nextTurn", "previewZoomIn"]);
  expect(ids("ctrl++")).toEqual(["nextTurn", "previewZoomIn"]);
  expect(ids("nextTurn")).toContain("nextTurn");
  expect(ids("términalFocus")).toContain("newThread");
  expect(ids("unassigned")).toContain("sidebar");
  expect(ids("always")).not.toContain("sidebar");
  expect(ids("custom")).toContain("nextTurn");
});

test("preview hides disabled and shadowed shortcuts and JSON rejects invalid rules", () => {
  const map = parseBindings('{"nextTurn":[{"key":"Ctrl+X"}],"copy":[{"key":"Ctrl+C","when":"false"}]}');
  expect(previewRules(map, "cut")).toEqual([]);
  expect(previewRules(map, "copy")).toEqual([]);
  expect(() => parseBindings('{"cut":"Ctrl+"}')).toThrow();
  expect(() => parseBindings('{"cut":[{"key":"Ctrl+X","when":"foo &&"}]}')).toThrow();
});
