import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright";
import { join } from "node:path";

let browser: Browser;
let page: Page;
const errors: string[] = [];
beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, "../test/dialogs.tsx")],
    target: "browser",
    format: "iife",
  });
  if (!build.success) throw new AggregateError(build.logs);
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 520, height: 280 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(2500);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setContent('<!doctype html><div id="root"></div>');
  await page.addStyleTag({ path: join(import.meta.dir, "../style.css") });
  for (const file of build.outputs) {
    if (file.path.endsWith(".css")) await page.addStyleTag({ content: await file.text() });
    if (file.path.endsWith(".js")) await page.addScriptTag({ content: await file.text() });
  }
}, 30000);

afterAll(async () => {
  await browser?.close();
  expect(errors).toEqual([]);
});

const focus = () => page.evaluate(() => document.activeElement?.textContent);
const key = (key: string) => page.keyboard.press(key);
const thread = () => page.getByText("Thread", { exact: true });

test("menus flip at the bottom right and cancel one level at a time", async () => {
  await thread().press("Enter");
  expect(await focus()).toBe("Pinned");
  await key("End");
  await key("ArrowRight");
  expect(await focus()).toBe("Path");
  const menus = page.getByRole("menu");
  const root = (await menus.first().boundingBox())!;
  const child = (await menus.last().boundingBox())!;
  expect(root.y + root.height).toBeLessThan((await thread().boundingBox())!.y);
  expect(child.x + child.width).toBeLessThanOrEqual(root.x + 1);
  await key("ArrowLeft");
  expect(await focus()).toBe("Copy");
  await key("Enter");
  expect(await focus()).toBe("Path");
  await key("Escape");
  expect(await focus()).toBe("Copy");
  await key("Escape");
  expect(await focus()).toBe("Thread");
});

test("nested menu actions restore the trigger and destructive questions ignore confirm autofocus", async () => {
  await thread().press("Enter");
  await key("End");
  await key("ArrowRight");
  await key("Space");
  expect(await focus()).toBe("Cancel");
  await key("Enter");
  expect(await focus()).toBe("Thread");
  await key("Enter");
  await key("Space");
  expect(await focus()).toBe("Unpin");
  await key("Escape");
  expect(await focus()).toBe("Thread");
});

test("Enter saves a dirty tab by default, with keyboard access to keep or discard", async () => {
  const trigger = page.getByText("Close tab", { exact: true });
  const result = page.locator("output");
  await trigger.press("Enter");
  expect(await focus()).toBe("Save and close");
  expect(await page.locator("[data-variant=primary]").innerText()).toBe("Save and close");
  await key("Tab");
  expect(await focus()).toBe("Keep editing");
  await key("Enter");
  expect(await result.innerText()).toBe("");
  expect(await focus()).toBe("Close tab");
  await key("Enter");
  await key("Enter");
  expect(await result.innerText()).toBe("Saved");
  await key("Enter");
  await key("Shift+Tab");
  expect(await focus()).toBe("Discard edits");
  await key("Enter");
  expect(await result.innerText()).toBe("Discard edits");
});

test("W Midnight confirmations use a plain scrim and fit narrow windows", async () => {
  const viewport = page.viewportSize()!;
  await page.getByText("Close tab", { exact: true }).press("Enter");
  const dialog = page.getByRole("alertdialog");
  const styles = await dialog.evaluate((node) => {
    const scrim = getComputedStyle(node, "::backdrop");
    const primary = getComputedStyle(node.querySelector("[data-variant=primary]")!);
    return {
      width: node.getBoundingClientRect().width,
      background: scrim.backgroundColor,
      filter: scrim.backdropFilter,
      button: primary.backgroundColor,
      outline: primary.outlineStyle,
    };
  });
  expect(styles).toEqual({
    width: 468,
    background: "rgba(0, 0, 0, 0.5)",
    filter: "none",
    // The focused primary button takes its hover fill, as in W Code.
    button: "rgb(47, 102, 180)",
    outline: "solid",
  });
  await page.setViewportSize({ width: 320, height: 280 });
  const box = (await dialog.boundingBox())!;
  expect(box.width).toBeCloseTo(320 * 0.92, 1);
  expect(box.x + box.width / 2).toBeCloseTo(160, 1);
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(await focus()).toBe("Save and close");
  await key("Escape");
  await page.setViewportSize(viewport);
});

// A centered dialog can start on half a pixel. A label a fraction away from its box then rounds the
// other way and sits a pixel too low.
test("labels stay whole pixels away from the box of their button", async () => {
  const fractions = () =>
    page.locator("button:visible").evaluateAll((buttons) =>
      buttons.map((button) => {
        const label = document.createRange();
        label.selectNodeContents(button);
        const gap = label.getBoundingClientRect().top - button.getBoundingClientRect().top;
        return [button.textContent, Math.abs(gap - Math.round(gap)).toFixed(1)];
      }),
    );
  await page.getByText("Close tab", { exact: true }).press("Enter");
  const found = await fractions();
  expect(found.map(([label]) => label)).toContain("Save and close");
  expect(found.filter(([, fraction]) => fraction !== "0.0")).toEqual([]);
  await key("Escape");
});

test("a non-modal form repositions on resize and yields focus on outside click", async () => {
  const trigger = page.getByRole("button", { name: "Settings" });
  await trigger.click();
  const popover = page.getByRole("dialog");
  expect(await page.getByLabel("Name").evaluate((node) => node === document.activeElement)).toBe(true);
  await page.setViewportSize({ width: 320, height: 200 });
  await page.waitForFunction(
    () => document.querySelector('[role="dialog"]')!.getBoundingClientRect().right <= innerWidth,
  );
  await key("Escape");
  expect(await focus()).toBe("Settings");
  await trigger.click();
  await thread().click();
  await popover.waitFor({ state: "detached" });
  await key("Escape");
  expect(await focus()).toBe("Thread");
});
