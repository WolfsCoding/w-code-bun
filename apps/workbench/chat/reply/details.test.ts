import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkDetails } from "./details";

const render = (text: string) =>
  renderToStaticMarkup(
    createElement(Markdown, {
      skipHtml: true,
      remarkPlugins: [remarkGfm, remarkDetails],
      children: text,
    }),
  ).replace(/\n/g, "");
const section = (title: string, body: string, open = "") =>
  `<details${open}><summary>${title}</summary>${body}</details>`;

test("folds what stands between the tags", () => {
  const log = section("Log", "<p>One <strong>two</strong></p>");
  expect(render("<details>\n<summary>Log</summary>\n\nOne **two**\n\n</details>\n\nAfter")).toBe(
    log + "<p>After</p>",
  );
  // Without blank lines Markdown takes all of it for one block of HTML.
  expect(render("<details><summary>Log</summary>\nOne **two**\n</details>\nAfter")).toBe(
    log + "<p>After</p>",
  );
  expect(render("<details>\n<summary>Log</summary>\n\nOne **two**</details>\n\nAfter")).toBe(
    log + "<p>After</p>",
  );
  expect(render("<details open>\n<summary>Log</summary>\n\n- a\n\n</details>")).toBe(
    section("Log", "<ul><li>a</li></ul>", ' open=""'),
  );
});

test("reads a title as one line of text", () => {
  const title = (text: string) => render(`<details>\n<summary>${text}</summary>\n\nx\n\n</details>`);
  expect(title("1. Set\n  up")).toBe(section("1. Set up", "<p>x</p>"));
  expect(title("<b>Run</b> `a &lt; b` &amp; more")).toBe(
    section("Run <code>a &amp;lt; b</code> &amp; more", "<p>x</p>"),
  );
  expect(render("<details>\n\nx\n\n</details>")).toBe(section("Details", "<p>x</p>"));
});

test("adds no space inside a title", () => {
  const html = renderToStaticMarkup(
    createElement(Markdown, {
      remarkPlugins: [remarkDetails],
      children: "<details><summary>a**b**`c`</summary></details>",
    }),
  );
  expect(html).toContain("<summary>a<strong>b</strong><code>c</code></summary>");
});

test("nests, and keeps a section in its list item", () => {
  expect(
    render(
      "<details>\n<summary>A</summary>\n\n<details>\n<summary>B</summary>\n\nb\n\n</details>\n\na\n\n</details>",
    ),
  ).toBe(section("A", section("B", "<p>b</p>") + "<p>a</p>"));
  expect(render("- one\n\n  <details>\n  <summary>A</summary>\n\n  a\n\n  </details>\n\n- two")).toBe(
    `<ul><li><p>one</p>${section("A", "<p>a</p>")}</li><li><p>two</p></li></ul>`,
  );
});

test("holds while a section streams in", () => {
  expect(render("<details>\n<summary>Lo")).toBe(section("Lo", ""));
  expect(render("<details>\n<summary>Log</summary>\n\nOne")).toBe(section("Log", "<p>One</p>"));
  expect(render("Text\n\n</details>\n\n</summary>\n\nMore")).toBe("<p>Text</p><p>More</p>");
});

test("leaves other tags out and code alone", () => {
  expect(
    render(
      '<details onclick="a()" open="x">\n<summary style="b"><img src=x onerror=c>T</summary>\n<script>d</script>\n\n<iframe src="e"></iframe>\n\nf\n\n</details>',
    ),
  ).toBe(section("T", "<p>f</p>", ' open=""'));
  expect(render("```html\n<details>\n```\n\n`<details>` x")).toBe(
    '<pre><code class="language-html">&lt;details&gt;</code></pre><p><code>&lt;details&gt;</code> x</p>',
  );
});
