import { expect, test } from "bun:test";
import { TextBuffer, caret } from "./model";
import { reloadSelection } from "./reload";

const source = Array.from(
  { length: 180 },
  (_, i) => "export const item" + String(i + 1).padStart(3, "0") + " = " + (i + 1) + ";\n",
).join("");
const insert = "// alpha\n// beta\n// gamma\n" + source;
const remove = source.slice(78);
const touch = source.replace("export const item007", "expUPDATED const item007");

for (const backward of [false, true]) {
  const direction = backward ? "backward" : "forward";
  const select = (start: number) => ({ start, end: start + 7, backward });
  const range = select(158);
  test("visible " + direction + " selection follows the unchanged lines through disk edits", () => {
    for (const [updated, offset] of [
      [insert, 184],
      [remove, 80],
    ] as const) {
      const buffer = new TextBuffer(source);
      const after = buffer.reload(updated.replaceAll("\n", "\r\n"), range);
      expect(after).toEqual(select(offset));
      expect(buffer.text.slice(after.start, after.end)).toBe("port co");
      expect(buffer.history()).toEqual(range);
      expect(buffer.value).toBe(source);
      expect(buffer.history(true)).toEqual(after);
      expect(buffer.value).toBe(updated.replaceAll("\n", "\r\n"));
    }
    const buffer = new TextBuffer(source);
    expect(buffer.reload(touch, range)).toEqual(caret(186));
    expect(buffer.text.slice(186)).toStartWith("export const item008");
    expect(buffer.history()).toEqual(caret(182));
    expect(buffer.history(true)).toEqual(caret(186));
  });

  test("dormant " + direction + " view restores line and column before typing and undo", () => {
    for (const [text, start, undo, selected] of [
      [insert, 106, 80, "port co"],
      [remove, 158, 236, "port co"],
      [touch, 158, 158, "pUPDATE"],
    ] as const) {
      const buffer = new TextBuffer(source);
      const restored = buffer.reload(text, range, true);
      expect(restored).toEqual(select(start));
      expect(buffer.text.slice(restored.start, restored.end)).toBe(selected);
      expect(buffer.history()).toEqual(select(undo));
      expect(buffer.history(true)).toEqual(restored);
    }
  });
}

test("line replacements track UTF-16 offsets and matching prefixes without matching partial lines", () => {
  const text = "export const a\nexport const b\n";
  const next = "export const z = '🌕'\n" + text;
  expect(reloadSelection(text, next, caret(4), false).after).toEqual(
    caret(4 + next.length - text.length),
  );
  expect(reloadSelection(text, next, caret(4), true).after).toEqual(caret(4));
  expect(reloadSelection(text, "x\ny", caret(9), true).after).toEqual(caret(1));
  expect(reloadSelection(text, "", caret(9), false).after).toEqual(caret(0));
});

test("a sibling reload restores an unmounted tab without mutating the saved view or reloading twice", () => {
  const buffer = new TextBuffer(source);
  const view = Object.freeze({ start: 158, end: 165, backward: true, top: 72, left: 3 });
  buffer.views.set("left", view);
  expect(buffer.receive(insert, caret(158))).toEqual(caret(184));
  expect(buffer.receive(insert, caret(0))).toBeUndefined();
  expect(buffer.viewFor("left", view)).toEqual({ ...view, start: 106, end: 113 });
  expect(buffer.history()).toEqual(caret(158));
  expect(buffer.viewFor("left")).toEqual(view);
  expect(buffer.history()).toBeUndefined();
});
