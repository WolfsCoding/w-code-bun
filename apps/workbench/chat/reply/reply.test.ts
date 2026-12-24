import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { isClosed, splitBlocks } from "./blocks";
import { remarkDetails } from "./details";
import { remarkMath } from "./math";

const render = (text: string) =>
  renderToStaticMarkup(
    createElement(Markdown, {
      skipHtml: true,
      remarkPlugins: [remarkGfm, remarkMath, remarkDetails],
      children: text,
    }),
  );
const lines = (html: string) => html.replace(/\n/g, "");

const samples = {
  prose: "One\ntwo\n\nThree **four**\n\n## Five\n\n---\n\nSix",
  code: "Before\n\n```ts\nconst a = 1;\n\n# not a heading\n```\n\nAfter",
  tildes: "~~~\n```\n\n~~~\n\nAfter\n\n```\nx\n\ny\n```",
  list: "- one\n\n  more\n\n- two\n\n  ```js\n  a\n\n  b\n  ```\n\nAfter\n\n1. x\n\n2. y",
  itemFence: "- ```js\n  a\n\n  b\n  ```\n\nAfter",
  quote: "> a\n>\n> ```\n> b\n> ```\n\nAfter",
  table: "| a | b |\n| - | -: |\n| 1 | 2 |\n\nAfter",
  math: "$$\na\n\nb\n$$\n\nAfter\n\n\\[\nx\n\ny\n\\]\n\nEnd \\[ z \\]\n\nLast",
  footnote: "A[^1]\n\nB\n\n[^1]: Note",
  definition: "See [the docs][d].\n\nMore\n\n[d]: https://example.com",
  html: "<!-- a\n\nb -->\n\nAfter",
  details:
    "Before\n\n<details>\n<summary>A</summary>\n\nOne\n\n<details>\n\nTwo\n\n</details>\n\nThree\n\n</details>\n\nAfter\n\nEnd",
  openDetails: "Before\n\n<details>\n\nOne\n\nTwo",
  open: "Text\n\n```ts\nconst a = 1;\n\nstill code",
  windows: "One\r\n\r\n```\r\na\r\n\r\nb\r\n```\r\n\r\nTwo",
};
for (const [name, text] of Object.entries(samples))
  test(`cutting ${name} into blocks renders the same`, () => {
    const blocks = splitBlocks(text);
    expect(blocks.join("")).toBe(text);
    expect(lines(blocks.map(render).join(""))).toBe(lines(render(text)));
  });

test("finished blocks keep their text while the last one grows", () => {
  const text = Object.values(samples).slice(0, 7).join("\n\n");
  let before: string[] = [];
  for (let end = 0; end <= text.length; end += 7) {
    const now = splitBlocks(text.slice(0, end));
    expect(now.slice(0, Math.max(0, before.length - 1))).toEqual(before.slice(0, -1));
    before = now;
  }
  expect(before.length).toBeGreaterThan(8);
});

test("knows when a fenced block has ended", () => {
  expect(isClosed("```mermaid\ngraph TD\n```", 1)).toBe(true);
  expect(isClosed("````mermaid\ngraph TD\n```", 1)).toBe(false);
  expect(isClosed("```mermaid\ngraph TD\n``", 1)).toBe(false);
  expect(isClosed("```mermaid", 1)).toBe(false);
  expect(isClosed("```mermaid\ngraph TD\n      ```", 7)).toBe(true);
  expect(isClosed("~~~mermaid\n> graph TD\n> ~~~", 3)).toBe(true);
  expect(isClosed("$$\nx\n$$", 1)).toBe(true);
  expect(isClosed("$$\nx", 1)).toBe(false);
  expect(isClosed("\\[ x \\]", 1)).toBe(true);
  expect(isClosed("\\[\nx", 1)).toBe(false);
});

const formulas = (text: string) =>
  [...render(text).matchAll(/<code class="language-math[^>]*>([^<]*)</g)].map((match) => match[1]);
test("reads the math agents write", () => {
  expect(formulas("Inline $x^2$, \\(y\\) and $a\\$b$.")).toEqual(["x^2", "y", "a\\$b"]);
  expect(formulas("$$\nE=mc^2\n$$\n\n\\[\na+b\n\\]")).toEqual(["E=mc^2", "a+b"]);
});
test("leaves prices, variables and code alone", () => {
  for (const text of [
    "It costs $5 and $10 today.",
    "**$10** vs **$20**",
    "Copy $HOME to $PATH",
    "Between $5 and\n$6$7",
    "Run `echo $a$`",
    "\\$x$",
  ])
    expect(formulas(text)).toEqual([]);
  expect(render("**$10** vs **$20**")).toBe("<p><strong>$10</strong> vs <strong>$20</strong></p>");
});
