import { expect, test } from "bun:test";
import { chromium } from "playwright";
import { join } from "node:path";

test("sidebar responds to device preferences, local overrides and modal shortcut ownership", async () => {
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, "test/preferences.tsx")],
    target: "browser",
    format: "iife",
  });
  if (!build.success) throw new AggregateError(build.logs);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 520, height: 800 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(2500);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) =>
      route.request().isNavigationRequest()
        ? route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="root"></div>' })
        : route.abort(),
    );
    await page.goto("http://localhost/");
    await page.addStyleTag({ path: join(import.meta.dir, "../style.css") });
    for (const file of build.outputs) {
      if (file.path.endsWith(".css")) await page.addStyleTag({ content: await file.text() });
      if (file.path.endsWith(".js")) await page.addScriptTag({ content: await file.text() });
    }
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const row = (name: string) => page.locator('[data-thread="' + name + '"]');
    const active = () => page.locator('[data-section="Active"] .tb-title').allTextContents();
    const menu = async (name: string) => {
      await page.locator(".tb-list").click({ button: "right", position: { x: 100, y: 500 } });
      await page.getByText(name, { exact: true }).click();
    };
    const pin = () => page.keyboard.press("Control+Alt+Shift+p");
    const question = page.getByRole("alertdialog");
    expect(errors).toEqual([]);
    await button("Pinned").waitFor();
    expect(await active()).toEqual(["Latest", "Newest", "Busy"]);
    expect(await page.locator(".tb-group").count()).toBe(0);
    await menu("Add Project…");
    expect(await page.locator("body").getAttribute("data-added")).toBe("yes");
    await menu("Project Folders");
    const folders = page.locator(".tb-group .tb-toggle");
    expect(await folders.locator(".clip").allTextContents()).toEqual(["orbit", "comet"]);
    await folders.first().click();
    expect(await folders.locator(".tb-total").allTextContents()).toEqual(["2"]);
    await folders.first().click();
    await page.getByLabel("Project options").nth(1).click();
    await page.getByText("New Thread in comet", { exact: true }).click();
    expect(await page.locator("body").getAttribute("data-started")).toBe("/comet");
    await page.getByLabel("Project options").nth(1).click();
    await page.getByText("Remove comet", { exact: true }).click();
    expect(await page.locator("body").getAttribute("data-removed")).toBe("/comet");
    await menu("Project Folders");
    await button("Only comet").click();
    expect(await active()).toEqual(["Latest"]);
    expect(await row("Pinned").count()).toBe(0);
    await button("All projects").click();
    await menu("Sort by Creation Date");
    expect(await active()).toEqual(["Newest", "Busy", "Latest"]);
    await button("Change settings").click();
    expect(await page.locator(".tb-group").count()).toBe(0);
    expect(await row("Busy").getAttribute("data-section")).toBe("Working");
    expect(await active()).toEqual(["Newest", "Latest"]);
    await menu("Sort by Last Activity");
    expect(await active()).toEqual(["Latest", "Newest"]);
    await button("Pinned").click({ button: "right" });
    expect(await page.getByRole("menuitem", { name: "Unpin", exact: true }).getAttribute("aria-keyshortcuts")).toBe(
      "Control+Alt+Shift+P",
    );
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      window.addEventListener("keydown", (event) => {
        if (
          !event.defaultPrevented &&
          event.ctrlKey &&
          event.shiftKey &&
          event.key.toLowerCase() === "p"
        ) {
          document.body.dataset.palette = "opened";
        }
      });
    });
    await page.keyboard.press("Control+Shift+p");
    expect(await page.locator("body").getAttribute("data-palette")).toBe("opened");
    expect(await question.count()).toBe(0);
    await page.evaluate(() => {
      delete document.body.dataset.palette;
      document.querySelector("dialog")!.showModal();
    });
    await pin();
    await page.keyboard.press("Control+Shift+s");
    await page.keyboard.press("Control+2");
    expect(await question.count()).toBe(0);
    expect(await page.locator(".current").getAttribute("data-thread")).toBe("Pinned");
    expect(await row("Pinned").getAttribute("data-section")).toBe("Pinned");
    await page.evaluate(() => {
      document.querySelector("dialog")!.close();
      delete document.body.dataset.palette;
    });
    await pin();
    await question.waitFor();
    expect(await page.locator("body").getAttribute("data-palette")).toBeNull();
    await page.keyboard.press("Escape");
    expect(await row("Pinned").getAttribute("data-section")).toBe("Pinned");
    await button("Pinned").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Unpin" }).click();
    await question.getByRole("button", { name: "Unpin" }).click();
    expect(await row("Pinned").getAttribute("data-section")).toBe("Active");
    await page.locator(".tb-toggle").filter({ hasText: "Settled" }).click();
    await button("Past").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Archive Thread" }).click();
    await question.getByRole("button", { name: "Cancel" }).click();
    expect(await row("Past").getAttribute("data-section")).toBe("Settled");
    await button("Past").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Archive Thread" }).click();
    await question.getByRole("button", { name: "Archive" }).click();
    await row("Past").waitFor({ state: "detached" });
    expect(await page.locator(".tb-toggle").filter({ hasText: "Archived" }).count()).toBe(0);
    await button("Busy").click({ button: "right" });
    expect(await page.getByRole("menuitem", { name: "Delete Thread" }).isDisabled()).toBeTrue();
    await page.keyboard.press("Escape");
    await button("Newest").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete Thread" }).click();
    await question.getByRole("button", { name: "Cancel" }).click();
    expect(await active()).toEqual(["Latest", "Pinned", "Newest"]);
    await button("Newest").click({ modifiers: ["Control"] });
    await button("Latest").click({ modifiers: ["Control"] });
    await button("Latest").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete 2 Threads" }).click();
    await question.getByRole("button", { name: "Delete" }).click();
    await question.waitFor({ state: "detached" });
    expect(await active()).toEqual(["Pinned"]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 15000);
