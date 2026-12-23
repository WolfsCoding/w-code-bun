import { expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { continueBlock, indentBlock, isEmphasis, liveMarkdown, takesEnter } from "./liveMarkdown";

/** Runs a command on text in which | is the cursor, or two of them a selection. */
function edit(text: string, run: (target: Parameters<typeof continueBlock>[0]) => boolean) {
  const [before, middle, after] = text.split("|");
  const doc = before + middle + (after ?? "");
  const head = after === undefined ? before.length : before.length + middle.length;
  let state = EditorState.create({
    doc,
    selection: { anchor: before.length, head },
    extensions: liveMarkdown,
  });
  const done = run({ state, dispatch: (change) => (state = change.state) });
  if (!done) return false;
  const { from, to, empty } = state.selection.main;
  const result = state.doc.toString();
  return (
    result.slice(0, from) + "|" + (empty ? "" : result.slice(from, to) + "|") + result.slice(to)
  );
}
const enter = (text: string) => edit(text, continueBlock);
const tab = (text: string, by: -1 | 1 = 1) => edit(text, (view) => indentBlock(view, by));

test("a new line goes on with lists, tasks and quotes", () => {
  expect(enter("- one|")).toBe("- one\n- |");
  expect(enter("* one| two")).toBe("* one\n* | two");
  expect(enter("9. nine|")).toBe("9. nine\n10. |");
  expect(enter("- [x] done|")).toBe("- [x] done\n- [ ] |");
  expect(enter("> said|")).toBe("> said\n> |");
  expect(enter("- one\n  - two|")).toBe("- one\n  - two\n  - |");
  expect(enter("Plain|")).toBeFalse();
  expect(enter("|- one")).toBeFalse();
});

test("an empty item leaves its list, one level at a time", () => {
  expect(enter("- one\n- |")).toBe("- one\n|");
  expect(enter("- one\n  - |")).toBe("- one\n- |");
  expect(enter("> said\n> |")).toBe("> said\n|");
  expect(enter("> - one\n> - |")).toBe("> - one\n> |");
});

test("code keeps its indentation until two blank lines or a closing fence end it", () => {
  expect(enter("```ts\n  if (a) {|")).toBe("```ts\n  if (a) {\n  |");
  expect(enter("```ts\n- one|")).toBe("```ts\n- one\n|");
  expect(enter("```ts\na\n|")).toBe("```ts\na\n\n|");
  expect(enter("```ts\na\n\n|")).toBe("```ts\na\n```\n|");
  expect(enter("```ts\na\n\n|\n```")).toBe("```ts\na\n```\n|");
  expect(enter("```ts\na\n```|")).toBeFalse();
});

test("Enter stays in a code block and sends elsewhere", () => {
  const at = (text: string, typed = true) => {
    const state = EditorState.create({
      doc: text.replace("|", ""),
      selection: { anchor: text.indexOf("|") },
      extensions: liveMarkdown,
    });
    return takesEnter(state, typed);
  };
  expect(at("Look:\n```|")).toBeTrue();
  expect(at("```\ncode|\n```")).toBeTrue();
  expect(at("```\ncode\n```|")).toBeTrue();
  expect(at("```\ncode\n```|", false)).toBeFalse();
  expect(at("```\ncode\n```\nWhy?|")).toBeFalse();
  expect(at("- one|")).toBeFalse();
  expect(at("Use `code|")).toBeFalse();
});

test("Tab indents items and code, and is free elsewhere", () => {
  expect(tab("- one\n- two|")).toBe("- one\n  - two|");
  expect(tab("1. one\n2. two|")).toBe("1. one\n   2. two|");
  expect(tab("- one\n  - two|", -1)).toBe("- one\n- two|");
  expect(tab("```\n|a\nb|\n```")).toBe("```\n  |a\n  b|\n```");
  expect(tab("```\na|\n```")).toBe("```\na  |\n```");
  expect(tab("```\n  a|\n```", -1)).toBe("```\na|\n```");
  expect(tab("Plain|")).toBeFalse();
});

test("globs and names with underscores are not emphasis", () => {
  expect(isEmphasis("**now**", " ", ".")).toBeTrue();
  expect(isEmphasis("_really_", "(", ")")).toBeTrue();
  expect(isEmphasis("__very important__", "", "")).toBeTrue();
  expect(isEmphasis("__init__", " ", " ")).toBeFalse();
  expect(isEmphasis("*.ts and lib/*", "/", ".")).toBeFalse();
  expect(isEmphasis("*.ts, lib/*", "", "")).toBeFalse();
});
