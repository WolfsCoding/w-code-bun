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
  // Chromium refuses pointer capture in a document rewritten after the mouse touched it.
  await page.goto("about:blank");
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
  expect(await tip().locator("kbd").allInnerTexts()).toEqual(["Ctrl", "S"]);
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

test("hovering a partly visible select option leaves scrolling to the user", async () => {
  await page.addStyleTag({ content: ".wc-popover.wc-options-list { max-height: 76px }" });
  await fruit().click();
  const list = page.getByRole("listbox", { name: "Fruit" });
  const box = (await list.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + box.height - 5);
  await list.locator("[data-active]:hover").waitFor();
  expect(await active()).toBe("Blueberry");
  expect(await list.evaluate((node) => node.scrollTop)).toBe(0);
  await press("ArrowDown");
  expect(await active()).toBe("Cherry");
  expect(await list.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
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

const swatch = () => button("Accent color");
const picker = () => page.getByRole("dialog", { name: "Accent color" });
const square = () => page.getByRole("slider", { name: "Accent saturation and brightness" });
const hue = () => page.getByRole("slider", { name: "Accent hue" });
const hex = () => page.getByRole("textbox", { name: "Accent hex" });
const picked = () => page.locator("output").innerText();
const focused = (target: ReturnType<typeof page.locator>) =>
  target.evaluate((node) => node === document.activeElement);

test("a color picker moves with the arrow keys, keeps on Enter and restores on Escape", async () => {
  await swatch().press("Enter");
  expect(await focused(square())).toBe(true);
  // #336699 is hue 210, saturation 67%, brightness 60%.
  expect(await square().getAttribute("aria-valuetext")).toBe("Saturation 67%, brightness 60%");
  await press("Shift+ArrowUp");
  await press("Shift+ArrowLeft");
  expect(await square().getAttribute("aria-valuetext")).toBe("Saturation 57%, brightness 70%");
  await hue().focus();
  await press("ArrowRight");
  expect(await hue().getAttribute("aria-valuenow")).toBe("211");
  const kept = await picked();
  expect(kept).toBe(await hex().inputValue());
  expect(kept).not.toBe("#336699");
  // Enter confirms the color, not the form around it.
  await press("Enter");
  expect(await picker().count()).toBe(0);
  expect(await picked()).toBe(kept);
  expect(await focused(swatch())).toBe(true);
  await press("Enter");
  await press("ArrowDown");
  await press("ArrowRight");
  expect(await picked()).not.toBe(kept);
  await press("Escape");
  expect(await picker().count()).toBe(0);
  expect(await picked()).toBe(kept);
});

test("a color picker applies a typed hex and its swatches, and keeps the hue of a gray", async () => {
  await swatch().click();
  await hex().fill("00ff0");
  expect(await hex().getAttribute("aria-invalid")).toBe("true");
  expect(await picked()).toBe("#336699");
  await hex().fill("00ff00");
  expect(await picked()).toBe("#00ff00");
  expect(await hue().getAttribute("aria-valuenow")).toBe("120");
  await square().focus();
  for (let i = 0; i < 10; i++) await press("Shift+ArrowLeft");
  expect(await picked()).toBe("#ffffff");
  expect(await hue().getAttribute("aria-valuenow")).toBe("120");
  const swatches = picker().getByRole("button");
  expect(await swatches.count()).toBe(2);
  await button("#ff0000").focus();
  await press("Enter");
  expect(await picker().count()).toBe(0);
  expect(await picked()).toBe("#ff0000");
});

test("a color picker follows the mouse past its edge and a finger", async () => {
  await swatch().click();
  const box = (await square().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  expect(await square().getAttribute("aria-valuetext")).toBe("Saturation 50%, brightness 50%");
  await page.mouse.move(box.x + box.width + 60, box.y - 40);
  expect(await square().getAttribute("aria-valuetext")).toBe("Saturation 100%, brightness 100%");
  await page.mouse.up();
  await page.mouse.move(box.x + 5, box.y + 5);
  expect(await picked()).toBe("#0080ff");
  const touch = await page.context().newCDPSession(page);
  const point = (x: number, y: number) => ({ x: box.x + box.width * x, y: box.y + box.height * y });
  const send = (type: "touchStart" | "touchMove" | "touchEnd", points: { x: number; y: number }[]) =>
    touch.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  await send("touchStart", [point(0.5, 0.5)]);
  await send("touchMove", [point(0.5, 0.75)]);
  await send("touchMove", [point(0, 1)]);
  await send("touchEnd", []);
  await touch.detach();
  expect(await picked()).toBe("#000000");
  await page.mouse.click(400, 300);
  expect(await picker().count()).toBe(0);
  expect(await picked()).toBe("#000000");
});

test("a color picker settles a drag or a typed color once, and can add and clear a color", async () => {
  const settled = () => page.getByRole("status", { name: "Marker" }).innerText();
  const opener = button("Marker color");
  const popup = page.getByRole("dialog", { name: "Marker color" });
  await opener.click();
  await popup.getByRole("button", { name: "Add color" }).click();
  expect(await popup.count()).toBe(0);
  expect(await settled()).toBe("#2563eb");
  await opener.click();
  const box = (await popup.getByRole("slider", { name: /brightness/ }).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 4, box.y + box.height / 4);
  await page.mouse.move(box.x - 20, box.y - 20);
  expect(await settled()).toBe("#2563eb");
  await page.mouse.up();
  expect(await settled()).toBe("#2563eb #ffffff");
  await popup.getByRole("textbox").fill("");
  await popup.getByRole("textbox").pressSequentially("#ec4899");
  expect(await settled()).toBe("#2563eb #ffffff");
  await press("Escape");
  expect(await popup.count()).toBe(0);
  expect(await settled()).toBe("#2563eb #ffffff #ec4899");
  await opener.click();
  await popup.getByRole("button", { name: "Clear color" }).click();
  expect(await popup.count()).toBe(0);
  expect(await settled()).toBe("#2563eb #ffffff #ec4899 none");
});

function elementsWhere(
  path: string,
  text: string,
  banned: (tag: string, attributes: readonly ts.JsxAttributeLike[]) => boolean,
) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  (function visit(node: ts.Node) {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      banned(node.tagName.getText(), node.attributes.properties)
    )
      found.push(path + ":" + (source.getLineAndCharacterOfPosition(node.getStart()).line + 1));
    ts.forEachChild(node, visit);
  })(source);
  return found;
}
const nativeControls = (path: string, text: string) =>
  elementsWhere(path, text, (tag, attributes) => {
    const titled = attributes.some((item) => item.name?.getText() === "title");
    const color = attributes.some((item) => /^type=\{?["'`]color["'`]\}?$/.test(item.getText()));
    return (
      /^(select|datalist)$/.test(tag) || (/^[a-z]/.test(tag) && titled) || (tag === "input" && color)
    );
  });

/** Checkboxes, radios, sliders and switches that a page draws itself instead of taking from `ui`. */
const ownControls = (path: string, text: string) =>
  elementsWhere(
    path,
    text,
    (tag, attributes) =>
      /^[a-z]/.test(tag) &&
      attributes.some((item) =>
        /^(type=\{?["'`](checkbox|radio|range)|role=\{?["'`]switch)["'`]\}?$/.test(item.getText()),
      ),
  );

test("every checkbox, radio, slider and switch comes from the shared components", async () => {
  const banned = `<>
    <input type="checkbox" />
    <input type={"radio"} />
    <input type="range" />
    <button role="switch" />
    <input type="text" />
    <Checkbox />
  </>`;
  expect(ownControls("a.tsx", banned)).toEqual(["a.tsx:2", "a.tsx:3", "a.tsx:4", "a.tsx:5"]);
  const root = join(import.meta.dir, "..");
  const own: string[] = [];
  for await (const file of new Bun.Glob("**/*.tsx").scan(root)) {
    const path = file.replaceAll("\\", "/");
    // The pen colors of a drawing are radios that look like the color they pick.
    if (/^ui\/|(^|\/)test\/|^chat\/ImageDrawing\.tsx$/.test(path)) continue;
    own.push(...ownControls(path, await Bun.file(join(root, path)).text()));
  }
  expect(own).toEqual([]);
});

test("no element in the app uses a native tooltip, select or color picker", async () => {
  const banned = `<>
    <input type="color" />
    <input type={"color"} value="#fff" />
    <select />
    <i title="Tip" />
    <input type="text" />
    <Modal title="Fine" />
  </>`;
  expect(nativeControls("a.tsx", banned)).toEqual(["a.tsx:2", "a.tsx:3", "a.tsx:4", "a.tsx:5"]);
  const native: string[] = [];
  for (const folder of ["apps", "packages"]) {
    const root = join(import.meta.dir, "../../../..", folder);
    for await (const path of new Bun.Glob("**/*.tsx").scan(root)) {
      if (path.replaceAll("\\", "/") === "web/src/test/ui.tsx") continue;
      if (path.includes("node_modules")) continue;
      native.push(...nativeControls(path, await Bun.file(join(root, path)).text()));
    }
  }
  expect(native).toEqual([]);
});
