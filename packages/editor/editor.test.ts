import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { TextBuffer, caret, lineStarts, location } from "./model";
import { syntax } from "./syntax";

let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
let page: Page;
const problems: string[] = [];
setDefaultTimeout(15000);
beforeAll(async () => {
  const app = await Bun.build({
    entrypoints: [join(import.meta.dir, "test/harness.tsx")],
    target: "browser",
  });
  if (!app.success) throw new AggregateError(app.logs);
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/")
        return new Response(
          '<!doctype html><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>',
          { headers: { "Content-Type": "text/html" } },
        );
      const asset = app.outputs.find((x) => x.path.endsWith(path));
      return asset ? new Response(asset) : new Response(null, { status: 404 });
    },
  });
  browser = await chromium.launch();
  page = await browser.newPage();
  page.setDefaultTimeout(3500);
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(m.text());
  });
  page.on("response", (r) => {
    if (r.status() >= 400) problems.push(r.url());
  });
});
const input = () => page.getByRole("textbox", { name: /Code editor/ });
const content = () => input().inputValue();
const press = (key: string) => page.keyboard.press(key);
const type = (text: string) => page.keyboard.type(text);
const selection = () =>
  input().evaluate((node: HTMLTextAreaElement) =>
    node.value.slice(node.selectionStart, node.selectionEnd),
  );
const cursor = () => page.locator("#cursor").innerText();
beforeEach(async () => {
  await page.goto(server.url.href);
  await input().waitFor();
});
afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
});

test("W Midnight typography, colors and native accessible input", async () => {
  for (const [selector, property, value] of [
    [".we-editor", "backgroundColor", "rgb(25, 26, 28)"],
    [".we-input", "caretColor", "rgb(117, 170, 255)"],
    [".we-active", "backgroundColor", "rgb(52, 54, 58)"],
    [".we-number", "lineHeight", "18px"],
    [".we-function", "color", "rgb(210, 168, 255)"],
    [".we-variable", "color", "rgb(255, 166, 87)"],
    [".we-keyword", "color", "rgb(255, 123, 114)"],
    [".we-string", "color", "rgb(165, 214, 255)"],
  ] as const) {
    expect(
      await page
        .locator(selector)
        .first()
        .evaluate((el, key) => getComputedStyle(el)[key], property),
    ).toBe(value);
  }
  expect(await input().getAttribute("aria-label")).toContain("search.ts");
  expect(await page.locator(".we-source").getAttribute("aria-hidden")).toBe("true");
  await press("Control+m");
  await press("Tab");
  expect(await input().evaluate((e) => e === document.activeElement)).toBe(false);
});
test("typing, tab switch, undo, redo, closing and reopening", async () => {
  const original = await content();
  await type("// unsaved");
  await press("Enter");
  await page.click("#project");
  expect(await content()).not.toContain("unsaved");
  await page.click("#search");
  expect(await cursor()).toBe("2:1");
  expect(await content()).toStartWith("// unsaved\n");
  await press("Control+z");
  await press("Control+z");
  expect(await content()).toBe(original);
  await press("Control+Shift+z");
  expect(await content()).toStartWith("// unsaved");
  await page.click("#close");
  await page.click("#search");
  expect(await content()).toBe(original);
});
test("save, go to line:column, find, navigate, replace all and undo", async () => {
  await press("Control+s");
  expect(await page.locator("#saves").innerText()).toBe("1");
  await press("Control+g");
  await type("4:9");
  await press("Enter");
  expect(await cursor()).toBe("4:9");
  await page.click("#find");
  await type("term");
  expect(await selection()).toBe("term");
  expect(await page.locator(".we-hit").count()).toBe(2);
  await press("Enter");
  expect(await cursor()).toStartWith("5:");
  await press("Shift+Enter");
  expect(await cursor()).toStartWith("4:");
  await page.getByLabel("Toggle replace").click();
  await page.getByRole("textbox", { name: "Replace" }).fill("keyword");
  await press("Control+Enter");
  await press("Escape");
  expect((await content()).match(/keyword/g)).toHaveLength(2);
  await press("Control+z");
  expect(await content()).not.toContain("keyword");
});
test("pair insertion, indent, outdent, line comments, move, duplicate, delete and paste", async () => {
  await press("Control+a");
  await press("Backspace");
  await type("if (ok) {");
  await press("Enter");
  await type("go();");
  expect(await content()).toBe("if (ok) {\n  go();\n}");
  await press("Control+/");
  expect(await content()).toContain("  // go();");
  await press("Control+/");
  await press("Alt+Shift+ArrowDown");
  await press("Shift+Tab");
  expect(await content()).toContain("  go();\ngo();");
  await press("Alt+ArrowUp");
  expect(await content()).toContain("\ngo();\n  go();");
  await press("Control+Shift+k");
  expect(await content()).toBe("if (ok) {\n  go();\n}");
  await press("Control+a");
  await press("Tab");
  expect(await content()).toBe("  if (ok) {\n    go();\n  }");
  await press("Shift+Tab");
  await press("Control+a");
  await page.keyboard.insertText("é界😀\nnew");
  expect(await content()).toBe("é界😀\nnew");
  await press("Control+z");
  expect(await content()).toStartWith("if");
});
test("offers local words from open files and accepts a suggestion", async () => {
  await page.click("#project");
  await page.click("#search");
  await press("Control+End");
  await type("const first = {} as Project;");
  await press("Enter");
  await type("first.");
  await page.getByRole("option", { name: "tags", exact: true }).click();
  expect(await content()).toEndWith("first.tags");
  await type(" + sea");
  await press("Control+Space");
  await press("Tab");
  expect(await content()).toEndWith(" + searchProjects");
});
test("mouse selection, keyboard extension and line gutter", async () => {
  await input().dblclick({ position: { x: 14, y: 10 } });
  expect((await selection()).trim()).toBe("import");
  await page.locator(".we-number").nth(3).click();
  expect(await selection()).toBe("  const term = query.trim().toLowerCase();\n");
  await press("ArrowLeft");
  await press("Shift+End");
  expect(await selection()).toContain("const term");
});
test("scroll, selection and independent views survive switches, wrap and resize", async () => {
  await page.click("#long");
  await page.click("#reveal");
  await page.locator('[data-row="409"]').waitFor();
  expect(await selection()).toBe("sample409");
  const top = () => input().evaluate((n) => n.scrollTop);
  const old = await top();
  expect(old).toBeGreaterThan(6800);
  await page.click("#view");
  expect(await top()).toBe(0);
  await page.click("#view");
  expect(await top()).toBe(old);
  expect(await selection()).toBe("sample409");
  await press("End");
  await type("!");
  expect(await input().evaluate((n) => n.scrollLeft)).toBeGreaterThan(0);
  expect(await page.locator("#text").textContent()).toContain("\r\n");
  await page.click("#wrap");
  await page.locator("#frame").evaluate((n) => {
    (n as HTMLElement).style.width = "480px";
  });
  await page.click("#reveal");
  await page.waitForFunction(() => {
    const r = document.querySelector('[data-row="409"]')!.getBoundingClientRect();
    return r.top > 30 && r.bottom < 430;
  });
  expect(await input().evaluate((n) => n.scrollWidth === n.clientWidth)).toBe(true);
  expect((await page.locator(".we-editor").boundingBox())?.width).toBe(480);
});
test("host reload is undoable without echo", async () => {
  const original = await content();
  await page.click("#reload");
  expect(await content()).toBe("// reloaded\n");
  expect(await page.locator("#text").textContent()).toBe("");
  await input().focus();
  await press("Control+z");
  expect(await content()).toBe(original);
});
test("mixed endings, clamped locations, comments and quoted brackets", () => {
  const b = new TextBuffer("α\r\nb\nc\r");
  b.change(b.text + "!", caret(6), caret(7));
  b.history();
  expect(b.value).toBe("α\r\nb\nc\r");
  expect(location(b.text, lineStarts(b.text), 99, 99)).toEqual({ start: 6, end: 6 });
  const code = "/* [\n] */ function constructor() { return ')'; }";
  const { pairs, rows } = syntax(code, "a.ts", lineStarts(code));
  expect(pairs.size).toBe(4);
  expect(rows[1][0].kind).toBe("comment");
});
test("no asset or runtime failures", () => expect(problems).toEqual([]));
