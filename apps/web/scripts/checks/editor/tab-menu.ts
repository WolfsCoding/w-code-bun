import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Uses an isolated Orbit workspace and a disposable database.
const project = await fixture();
const file = (name: string) => join(project.root, "src", name);
for (const name of ["a.ts", "b.ts", "c.ts"]) await Bun.write(file(name), `// ${name}\n`);
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true }));
  const host = startHost({ ...project, assets: repoPath("dist") });
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  page.setDefaultTimeout(4500);
  await page.goto(host.url);
  const editor = page.getByRole("textbox", { name: /Code editor/ });
  await editor.waitFor();
  const tab = (name: string) => tip(page.locator(".tab"), "src/" + name);
  const menu = page.getByRole("menu", { name: /^Actions for / });
  const item = (name: string) => menu.getByRole("menuitem", { name, exact: true });
  const tabs = () => page.locator(".tab .clip").allTextContents();
  const active = () => page.locator(".tab.active .clip").textContent();
  const choose = async (name: string, label: string) => {
    await tab(name).click({ button: "right" });
    await item(label).click();
    await menu.waitFor({ state: "detached" });
  };
  const open = async (...names: string[]) => {
    for (const name of names) {
      if (await tab(name).count()) continue;
      await page.keyboard.press("Control+p");
      await page.keyboard.type(name);
      await page
        .getByRole("option", { name: new RegExp("^" + name.replace(".", "\\.")) })
        .first()
        .click();
      await tab(name).waitFor();
    }
  };
  const type = async (name: string) => {
    await tab(name).click();
    const input = page.getByRole("textbox", { name: new RegExp("Code editor.*" + name) });
    await input.waitFor();
    await input.press("Control+End");
    await page.keyboard.type("// edited");
  };
  const capture = async (name: string) => {
    const dir = process.env.WCB_EDITOR_SHOTS;
    if (dir) await page.screenshot({ path: join(dir, name + ".png"), animations: "disabled" });
  };
  await open("a.ts", "b.ts", "c.ts");
  assert.deepEqual(await tabs(), ["search.ts", "project.ts", "a.ts", "b.ts", "c.ts"]);

  // The menu opens under the tab that was clicked, which stays inactive.
  for (const name of ["project.ts", "b.ts"]) {
    await tab(name).click({ button: "right" });
    await menu.waitFor();
    const box = (await tab(name).locator("..").boundingBox())!;
    const at = (await menu.boundingBox())!;
    assert(Math.abs(at.x - box.x) <= 1, `${name}: menu at ${at.x}, tab at ${box.x}`);
    assert(at.y >= box.y + box.height - 1 && at.y <= box.y + box.height + 4);
    assert.equal(await active(), "c.ts");
    await capture("tab-menu-" + name);
  }
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });

  await choose("a.ts", "Copy path");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), file("a.ts"));
  await choose("a.ts", "Copy relative path");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "src/a.ts");

  await choose("a.ts", "Close to the right");
  assert.deepEqual(await tabs(), ["search.ts", "project.ts", "a.ts"]);
  assert.equal(await active(), "a.ts");
  await tab("a.ts").click({ button: "right" });
  assert(await item("Close to the right").isDisabled());
  await page.keyboard.press("Escape");

  // Pinned tabs stay when the others close.
  await choose("a.ts", "Pin tab");
  await choose("project.ts", "Close others");
  assert.deepEqual(await tabs(), ["a.ts", "project.ts"]);
  await choose("a.ts", "Close all");
  assert.deepEqual(await tabs(), ["a.ts"]);
  await choose("a.ts", "Unpin tab");

  // One question covers every unsaved file, and nothing closes until it is answered.
  await open("b.ts", "c.ts");
  await type("a.ts");
  await type("b.ts");
  await choose("c.ts", "Close all");
  const question = page.getByRole("alertdialog", { name: "Save changes to 2 files?" });
  await question.waitFor();
  await capture("tab-menu-unsaved");
  await question.getByRole("button", { name: "Keep editing" }).click();
  assert.deepEqual(await tabs(), ["a.ts", "b.ts", "c.ts"]);
  await choose("c.ts", "Close saved");
  assert.deepEqual(await tabs(), ["a.ts", "b.ts"]);
  await open("c.ts");
  await choose("c.ts", "Close all");
  await question.getByRole("button", { name: "Save and close" }).click();
  await page.locator(".tab").first().waitFor({ state: "detached" });
  assert.deepEqual(await tabs(), []);
  for (const name of ["a.ts", "b.ts"])
    assert.match(await Bun.file(file(name)).text(), /\/\/ edited/, name + " is saved");

  await open("a.ts", "b.ts");
  const before = await Bun.file(file("a.ts")).text();
  await type("a.ts");
  await type("b.ts");
  await choose("a.ts", "Close all");
  await question.getByRole("button", { name: "Discard edits" }).click();
  await page.locator(".tab").first().waitFor({ state: "detached" });
  assert.equal(await Bun.file(file("a.ts")).text(), before);

  // A split shows the clicked file, not the active one.
  await open("a.ts", "b.ts");
  await choose("a.ts", "Split right");
  await editor.nth(1).waitFor();
  const groups = page.getByRole("region", { name: "Editor group", exact: true });
  assert.deepEqual(await groups.nth(1).locator(".tab .clip").allTextContents(), ["a.ts"]);
  await tip(groups.nth(1), "src/a.ts").click({ button: "right" });
  await item("Close all").click();
  await groups.nth(1).waitFor({ state: "detached" });
  assert.deepEqual(await tabs(), ["a.ts", "b.ts"]);
  assert.deepEqual(failures, []);
  console.log(
    "Tab menu passed: place under the clicked tab, copy, close right, others, saved and all, pins, one question for unsaved files, and split.",
  );
});
