import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import ts from "typescript";

let browser: Browser;
let page: Page;
const errors: string[] = [];
let assets: { css: string; js: string };
beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, "../test/ui.tsx")],
    target: "browser",
    format: "iife",
  });
  if (!build.success) throw new AggregateError(build.logs);
  const read = (type: string) => build.outputs.find((file) => file.path.endsWith(type))!.text();
  assets = { css: await read(".css"), js: await read(".js") };
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 420, height: 320 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(2500);
  page.on("pageerror", (e) => errors.push(e.message));
}, 30000);
beforeEach(async () => {
  await page.mouse.move(200, 300);
  await page.setContent('<!doctype html><div id="root"></div>');
  await page.addStyleTag({ path: join(import.meta.dir, "../style.css") });
  await page.addStyleTag({ content: assets.css });
  await page.addScriptTag({ content: assets.js });
  await fruit().waitFor();
});
afterAll(async () => {
  await browser?.close();
  expect(errors).toEqual([]);
});

const press = (key: string) => page.keyboard.press(key);
const button = (name: string) => page.getByRole("button", { name });
const tip = () => page.locator(".wc-tooltip:popover-open");
const fruit = () => page.getByRole("combobox", { name: "Fruit" });
const active = () =>
  fruit().evaluate(
    (node) => document.getElementById(node.getAttribute("aria-activedescendant") ?? "")?.textContent,
  );

test("a tooltip sits 4px off its trigger with its shortcut and leaves on press", async () => {
  await button("Save").hover();
  await tip().waitFor();
  expect(await tip().innerText()).toBe("SaveCtrl+S");
  const box = (await tip().boundingBox())!;
  const anchor = (await button("Save").boundingBox())!;
  // There is no room above the first row, so it flips below.
  expect(box.y).toBe(anchor.y + anchor.height + 4);
  expect(box.x).toBeGreaterThanOrEqual(4);
  await page.mouse.down();
  await tip().waitFor({ state: "hidden" });
  await page.mouse.up();
});

test("a tooltip explains a disabled button and never leaves the window", async () => {
  await button("Commit").hover({ force: true });
  await tip().getByText("Stage changes first").waitFor();
  expect(await button("Commit").getAttribute("aria-describedby")).toBe("wc-tooltip");
  await button("Edge").hover();
  await tip().getByText("A long explanation").waitFor();
  const box = (await tip().boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(416);
  expect(await button("Commit").getAttribute("aria-describedby")).toBe(null);
});

test("a title set by a library becomes a tooltip", async () => {
  await page.getByText("Library").hover();
  await tip().getByText("Set by a library").waitFor();
  expect(await page.getByText("Library", { exact: true }).getAttribute("title")).toBe(null);
});

test("Tab shows a tooltip and Escape hides it", async () => {
  await press("Tab");
  await tip().getByText("Save").waitFor();
  await press("Escape");
  await tip().waitFor({ state: "hidden" });
});

test("a select opens on its value and picks with the keyboard", async () => {
  await fruit().focus();
  await press("ArrowDown");
  expect(await active()).toBe("Banana");
  await press("End");
  expect(await active()).toBe("Cherry");
  await press("ArrowUp");
  await press("Enter");
  expect(await fruit().innerText()).toBe("Blueberry");
  expect(await fruit().getAttribute("aria-expanded")).toBe("false");
  await press("Space");
  await press("Home");
  await press("Escape");
  expect(await fruit().innerText()).toBe("Blueberry");
  expect(await fruit().evaluate((node) => node === document.activeElement)).toBe(true);
});

test("typing in a select finds an option and repeats step through matches", async () => {
  await fruit().focus();
  await page.keyboard.type("ch");
  expect(await active()).toBe("Cherry");
  await press("Escape");
  await press("b");
  // Selected is Banana, so one "b" moves on to the next match.
  expect(await active()).toBe("Blueberry");
  await press("b");
  expect(await active()).toBe("Banana");
});

test("clicking an option inside a label picks it and stays closed", async () => {
  await fruit().click();
  const list = page.getByRole("listbox", { name: "Fruit" });
  const trigger = (await fruit().boundingBox())!;
  const box = (await list.boundingBox())!;
  expect(box.y).toBe(Math.round(trigger.y + trigger.height + 4));
  expect(box.width).toBeGreaterThanOrEqual(trigger.width);
  const text = list.locator("[role=option] > :last-child");
  const starts = await text.evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().x));
  expect(new Set(starts).size).toBe(1);
  await list.getByRole("option", { name: "Apple" }).click();
  expect(await fruit().innerText()).toBe("Apple");
  expect(await list.count()).toBe(0);
});

test("a suggestion field filters, picks and accepts other text", async () => {
  const field = page.getByRole("combobox", { name: "Model" });
  await field.click();
  expect(await page.getByRole("option").allInnerTexts()).toEqual(["opus", "sonnet", "sol"]);
  await field.pressSequentially("so");
  expect(await page.getByRole("option").allInnerTexts()).toEqual(["sonnet", "sol"]);
  await press("ArrowDown");
  await press("ArrowDown");
  await press("Enter");
  expect(await field.inputValue()).toBe("sol");
  await field.fill("custom-model");
  expect(await field.inputValue()).toBe("custom-model");
  expect(await page.getByRole("option").count()).toBe(0);
});

test("no element in the app uses a native tooltip or select", async () => {
  const native: string[] = [];
  for (const folder of ["apps", "packages"]) {
    const root = join(import.meta.dir, "../../..", folder);
    for await (const path of new Bun.Glob("**/*.tsx").scan(root)) {
      if (path.replaceAll("\\", "/") === "workbench/test/ui.tsx") continue;
      const source = ts.createSourceFile(
        path,
        await Bun.file(join(root, path)).text(),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );
      (function visit(node: ts.Node) {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
          const tag = node.tagName.getText();
          const titled = node.attributes.properties.some((item) => item.name?.getText() === "title");
          if (/^(select|datalist)$/.test(tag) || (/^[a-z]/.test(tag) && titled))
            native.push(path + ":" + (source.getLineAndCharacterOfPosition(node.pos).line + 1));
        }
        ts.forEachChild(node, visit);
      })(source);
    }
  }
  expect(native).toEqual([]);
});
