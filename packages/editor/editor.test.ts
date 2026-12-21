import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { buildEditor } from "./build";

let outdir: string;
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
let page: Page;
const problems: string[] = [];
setDefaultTimeout(30_000);

beforeAll(async () => {
  outdir = await mkdtemp(join(tmpdir(), "w-editor-"));
  const app = await Bun.build({
    entrypoints: [join(import.meta.dir, "test/harness.tsx")],
    outdir,
    target: "browser",
  });
  if (!app.success) throw new AggregateError(app.logs);
  await buildEditor(outdir);
  await Bun.write(
    join(outdir, "index.html"),
    '<!doctype html><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>',
  );
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      const file = Bun.file(join(outdir, pathname === "/" ? "index.html" : pathname));
      return (await file.exists()) ? new Response(file) : new Response(null, { status: 404 });
    },
  });
  browser = await chromium.launch();
  page = await browser.newPage();
  // Monaco rejects cancelled worker requests with "Canceled"; VS Code ignores these too.
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") problems.push(error.message);
  });
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
  });
  await page.goto(server.url.href);
  await page.locator(".monaco-editor .view-line").first().waitFor();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
  await rm(outdir, { recursive: true, force: true });
});

const lines = () => page.locator(".monaco-editor .view-lines");
const text = async () => (await lines().innerText()).replaceAll("\u00a0", " ");

test("highlights syntax with the W Midnight theme", async () => {
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".view-line span span")].some(
      (span) => getComputedStyle(span).color === "rgb(255, 123, 114)",
    ),
  );
  const colors = await page
    .locator(".view-line span span")
    .evaluateAll((spans) => [...new Set(spans.map((span) => getComputedStyle(span).color))]);
  expect(colors).toContain("rgb(255, 123, 114)");
  expect(colors.length).toBeGreaterThan(2);
  expect(
    await page.locator(".monaco-editor").evaluate((node) => getComputedStyle(node).backgroundColor),
  ).toBe("rgb(25, 26, 28)");
});

test("switching files keeps unsaved edits and undo history", async () => {
  await lines().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("// unsaved");
  await page.keyboard.press("Enter");
  await page.locator("#project").click();
  await page.waitForFunction(() =>
    document.querySelector(".view-lines")?.textContent?.includes("interface"),
  );
  expect(await text()).not.toContain("unsaved");
  await page.locator("#search").click();
  await page.waitForFunction(() =>
    document.querySelector(".view-lines")?.textContent?.includes("searchProjects"),
  );
  expect(await text()).toContain("// unsaved");
  expect(await page.locator("#cursor").innerText()).toBe("2:1");
  for (let i = 0; i < 6; i++) await page.keyboard.press("Control+z");
  await page.waitForFunction(
    () => !document.querySelector(".view-lines")?.textContent?.includes("unsaved"),
  );
  expect(await page.locator("#text").innerText()).toStartWith("import type");
});

test("Ctrl+S saves, Ctrl+G goes to a line, Ctrl+F opens find", async () => {
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => document.querySelector("#saves")?.textContent === "1");
  await page.keyboard.press("Control+g");
  await page.locator(".quick-input-widget input.input").waitFor();
  await page.keyboard.type("4");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#cursor")?.textContent === "4:1");
  await page.keyboard.press("Control+f");
  await page.locator(".find-widget.visible").waitFor();
  await page.keyboard.press("Escape");
});

test("TypeScript worker offers completions across open files", async () => {
  await page.keyboard.press("Control+End");
  await page.keyboard.type("const first = {} as Project;\nfirst.");
  await page.locator(".suggest-widget.visible").waitFor({ timeout: 30_000 });
  expect(await page.locator(".suggest-widget").innerText()).toContain("tags");
  await page.keyboard.press("Escape");
});

test("follows container resizes", async () => {
  await page.locator("#frame").evaluate((node) => {
    (node as HTMLElement).style.width = "500px";
  });
  await page.waitForFunction(
    () => document.querySelector(".monaco-editor")?.getBoundingClientRect().width === 500,
  );
});

test("a host reload of the open file is applied and can be undone", async () => {
  await page.locator("#reload").click();
  await page.waitForFunction(() =>
    document.querySelector(".view-lines")?.textContent?.includes("reloaded"),
  );
  await lines().click();
  await page.keyboard.press("Control+z");
  await page.waitForFunction(() =>
    document.querySelector(".view-lines")?.textContent?.includes("searchProjects"),
  );
});

test("loads every asset from the same origin without errors", () => {
  expect(problems).toEqual([]);
});
