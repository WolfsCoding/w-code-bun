import { expect, test } from "bun:test";
import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { remarkRemote, remarkTasks, setTask } from "./remoteText";

const parse = (text: string): Root =>
  fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
function boxes(text: string) {
  const tree = parse(text);
  remarkTasks()(tree, { value: text });
  const found: number[] = [];
  (function visit(node: Nodes) {
    const at = node.data && (node.data as { hProperties?: Record<string, number> }).hProperties;
    if (at) found.push(at["data-task"]);
    if ("children" in node) node.children.forEach(visit);
  })(tree);
  return found;
}

test("each task knows its own box, whatever surrounds it", () => {
  const text = [
    "Todo [x] in words",
    "- [ ] [linked](https://example.com) first",
    "  1. [x] nested",
    "> * [ ] quoted",
    "```\n- [ ] code\n```",
    "- [ ] **last**",
  ].join("\n\n");
  const found = boxes(text);
  expect(found.map((at) => text.slice(at, at + 8))).toEqual([
    "[ ] [lin",
    "[x] nest",
    "[ ] quot",
    "[ ] **la",
  ]);
  const [first, nested, , last] = found;
  expect(setTask(text, first, true)).toBe(text.replace("- [ ] [linked", "- [x] [linked"));
  expect(setTask(text, nested, false)).toBe(text.replace("[x] nested", "[ ] nested"));
  expect(setTask(text, last, true)).toEndWith("- [x] **last**");
});
test("a text without a box at that place stays as it is", () => {
  expect(setTask("- [link](https://example.com)", 2, true)).toBeUndefined();
  expect(setTask("- [ ] one", 40, true)).toBeUndefined();
});
test("a new line is a new line, as on GitHub", () => {
  const tree = parse("one\ntwo **three\nfour**");
  remarkRemote()(tree);
  const types: string[] | null = JSON.stringify(tree).match(/"type":"(break|text)"/g);
  expect(types).toEqual(["text", "break", "text", "text", "break", "text"].map((t) => `"type":"${t}"`));
});
