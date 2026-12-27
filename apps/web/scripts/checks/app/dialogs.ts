import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Locator } from "playwright";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true }));
  const host = startHost({ ...project, assets: repoPath("dist") });
  defer(() => host.close());
  const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  defer(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(4500);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const shot = async (name: string) => {
    const dir = process.env.WCB_DIALOG_SHOTS;
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: join(dir, name + ".png"), animations: "disabled" });
  };
  const press = (key: string) => page.keyboard.press(key);
  const focused = async (target: Locator) => {
    await target.waitFor();
    assert(
      await target.evaluate((node) => document.activeElement === node),
      "Expected focus on " + target,
    );
  };
  const title = (text: string) => tip(page, text);
  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  const composer = page.getByLabel("Message agent");
  await composer.focus();
  await press("Control+Shift+p");
  const input = page.getByRole("combobox", { name: "Type a command" });
  await focused(input);
  const palette = page.getByRole("dialog");
  const selected = page.getByRole("option", { selected: true });
  assert.equal(
    await selected.evaluate((node) => getComputedStyle(node).backgroundColor),
    "rgb(38, 62, 99)",
  );
  // rgb(30, 31, 34) at the default glass opacity.
  assert.match(
    await palette.evaluate((node) => getComputedStyle(node).backgroundColor),
    /^color\(srgb 0\.1176\d* 0\.1215\d* 0\.1333\d* \/ 0\.8\)$/,
  );
  await shot("palette");
  await press("End");
  assert.match(await selected.innerText(), /Organize project tags/);
  assert.equal(await input.getAttribute("aria-activedescendant"), await selected.getAttribute("id"));
  await press("ArrowDown");
  assert.match(await selected.innerText(), /New thread/);
  await press("Shift+Tab");
  await focused(input);
  await input.fill("noSuchResult");
  await page.getByText("No results found").waitFor();
  await press("Enter");
  await focused(input);
  await press("Escape");
  await focused(composer);
  await press("Control+Shift+p");
  await input.fill("thread");
  await press("ArrowDown");
  await shot("filtered");
  // The full list scrolls and this one does not. The rows keep their place.
  const rowBox = () => page.getByRole("option").first().boundingBox();
  await input.fill("");
  const scrolling = await rowBox();
  await input.fill("toggle");
  assert.deepEqual(await rowBox(), scrolling);
  await page.mouse.click(10, 160);
  await palette.waitFor({ state: "detached" });
  await focused(composer);

  const trigger = page.locator(".chat-head strong");
  const menu = page.getByRole("menu", { name: "Thread actions" });
  const actions = menu.getByRole("menuitem", { disabled: false });
  const rename = menu.getByRole("menuitem", { name: "Rename thread", exact: true });
  await trigger.click({ button: "right" });
  await focused(menu);
  await rename.hover();
  await focused(rename);
  const buttonBox = (await trigger.boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  assert.equal(menuBox.y, Math.round(buttonBox.y + buttonBox.height) + 4);
  assert(Math.abs(menuBox.x + menuBox.width - buttonBox.x - buttonBox.width) <= 1);
  await shot("thread-menu");
  await press("Escape");
  await menu.waitFor({ state: "detached" });
  await trigger.press("Shift+F10");
  await focused(actions.first());
  await press("ArrowUp");
  await focused(actions.last());
  await press("Home");
  await focused(actions.first());
  // Issue and pull request actions can precede Rename. Check each keyboard step.
  const renameIndex = (await actions.allTextContents()).indexOf("Rename thread");
  assert(renameIndex >= 0, "Rename thread must be an enabled action");
  for (let i = 1; i <= renameIndex; i++) {
    await press("ArrowDown");
    await focused(actions.nth(i));
  }
  await focused(rename);
  await press("Space");
  const prompt = page.getByRole("textbox", { name: "Thread title" });
  await focused(prompt);
  assert.equal(await prompt.evaluate((node) => (node as HTMLInputElement).selectionStart), 0);
  await press("Escape");
  await focused(trigger);
  await trigger.press("Shift+F10");
  await focused(actions.first());
  await press("Tab");
  await menu.waitFor({ state: "detached" });
  await trigger.click({ button: "right" });
  await composer.click();
  await menu.waitFor({ state: "detached" });
  await focused(composer);

  const closeTab = title("Close search.ts");
  const dirty = page.locator(".dot");
  const alert = page.getByRole("alertdialog");
  const keep = alert.getByText("Keep editing");
  const save = alert.getByRole("button", { name: "Save and close" });
  const discard = alert.getByRole("button", { name: "Discard edits" });
  const edit = async () => {
    await page.locator(".we-input").first().click();
    await press("Control+Home");
    await page.keyboard.insertText("// fixture edit");
    await dirty.waitFor();
  };
  await edit();
  await closeTab.click();
  await focused(save);
  assert.equal(await alert.locator("[data-variant=primary]").innerText(), "Save and close");
  await shot("confirmation");
  await press("Shift+Tab");
  await focused(discard);
  await press("Tab");
  await focused(save);
  await press("Tab");
  await focused(keep);
  await press("Control+s");
  await press("Control+Shift+p");
  await page.mouse.click(16, 190);
  await focused(keep);
  await press("Escape");
  await focused(closeTab);
  await dirty.waitFor();
  await press("Enter");
  await focused(save);
  await press("Tab");
  await focused(keep);
  await press("Enter");
  await alert.waitFor({ state: "detached" });
  await dirty.waitFor();
  await press("Control+Shift+p");
  await input.fill("reload from disk");
  await press("Enter");
  await focused(alert.getByText("Cancel"));
  await alert.getByText("Discard and reload").click();
  await dirty.waitFor({ state: "detached" });
  await edit();
  await closeTab.click();
  // Hold a failed save open to check that the user cannot edit or discard
  // underneath it. Retry through the real host after the error.
  const failure = Promise.withResolvers<void>();
  await page.route(
    "**/api/save",
    async (route) => {
      await failure.promise;
      await route.fulfill({ status: 400, body: "Fixture save conflict" });
    },
    { times: 1 },
  );
  await focused(save);
  await press("Enter");
  await alert.locator('[aria-busy="true"]').waitFor();
  await press("Escape");
  await discard.press("Enter");
  await dirty.waitFor();
  failure.resolve();
  await alert.getByRole("alert").filter({ hasText: "Fixture save conflict" }).waitFor();
  await save.click();
  await closeTab.waitFor({ state: "detached" });
  assert((await Bun.file(join(project.root, "src/search.ts")).text()).startsWith("// fixture edit"));
  // Exercise an uninterrupted keyboard save through the actual editor and host.
  const nextTab = title("Close project.ts");
  await edit();
  await nextTab.press("Enter");
  await focused(save);
  await press("Enter");
  await nextTab.waitFor({ state: "detached" });
  assert((await Bun.file(join(project.root, "src/project.ts")).text()).startsWith("// fixture edit"));
  assert.deepEqual(errors, []);
  console.log(
    "Dialog integration passed: palette, menus, focus, dismissal, shortcut isolation, reload and save.",
  );
});
