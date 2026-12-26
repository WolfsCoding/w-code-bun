import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { PluggableList } from "unified";
import { finishedText, isClosed, splitBlocks } from "./blocks";
import { remarkDetails } from "./details";
import { remarkMath } from "./math";
import { remarkWritten } from "./written";

const render = (text: string, remarkPlugins: PluggableList = [remarkGfm, remarkMath, remarkDetails]) =>
  renderToStaticMarkup(createElement(Markdown, { skipHtml: true, remarkPlugins, children: text }));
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
    expect(lines(blocks.map((block) => render(block)).join(""))).toBe(lines(render(text)));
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

test("a streaming text shows whole paragraphs, items and code blocks", () => {
  expect(finishedText("One\ntwo")).toBe("");
  expect(finishedText("One\ntwo\n\nThr")).toBe("One\ntwo");
  expect(finishedText("Steps:\n- one\n- tw")).toBe("Steps:\n- one");
  expect(finishedText("1. a\n2.")).toBe("");
  expect(finishedText("One\n\n## Two\n\nThr")).toBe("One");
  expect(finishedText("One\n\n**Two**\n\nThree\n\n")).toBe("One\n\n**Two**\n\nThree");
  expect(finishedText("One\n\n```ts\na\n\n- b\n")).toBe("One");
  expect(finishedText("One\n\n```ts\na\n\n- b\n```\nTw")).toBe("One\n\n```ts\na\n\n- b\n```");
  expect(finishedText("One\r\n\r\nTwo")).toBe("One");
  for (const text of Object.values(samples)) {
    let before = "";
    for (let end = 0; end <= text.length; end++) {
      const now = finishedText(text.slice(0, end));
      expect(now.startsWith(before)).toBe(true);
      before = now;
    }
  }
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
test("keeps the line breaks and the HTML someone types", () => {
  const written = (text: string) => lines(render(text, [remarkGfm, remarkWritten]));
  expect(written("One\ntwo **three\nfour**")).toBe("<p>One<br/>two <strong>three<br/>four</strong></p>");
  expect(written("Use <Button> here<br>")).toBe("<p>Use &lt;Button&gt; here&lt;br&gt;</p>");
  expect(written("> <div>\n> a\n> </div>\n\n```\nb\nc\n```")).toBe(
    "<blockquote><p>&lt;div&gt;<br/>a<br/>&lt;/div&gt;</p></blockquote><pre><code>bc</code></pre>",
  );
});
test("escaped brackets can stay text, as they do on GitHub", () => {
  const html = render("\\[skip\\] of \\(a\\) and $x$", [remarkGfm, [remarkMath, { brackets: false }]]);
  expect(html).toStartWith("<p>[skip] of (a) and <code");
});
test("reads the math agents write", () => {
  expect(formulas("Inline $x^2$, \\(y\\) and $a\\$b$.")).toEqual(["x^2", "y", "a\\$b"]);
  expect(formulas("$$\nE=mc^2\n$$\n\n\\[\na+b\n\\]")).toEqual(["E=mc^2", "a+b"]);
});
test("still reads math after brackets that never close", () => {
  expect(formulas("Escape \\[ first, then \\(x\\) and \\(y\\).")).toEqual(["x", "y"]);
  expect(formulas("Escape \\( first, then \\[x\\], \\( and \\(.")).toEqual(["x"]);
  expect(formulas("First \\(x\\), then \\( and \\(.\n\nNext \\(y\\)")).toEqual(["x", "y"]);
  expect(render("A \\(b and \\(c")).toBe("<p>A (b and (c</p>");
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
