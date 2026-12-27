// Run after build:web. Groups the fixture's threads through menus, dialogs and drags. Screenshots
// go to the folder given, or artifacts/thread-groups.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium, type Locator } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/thread-groups");
await mkdir(shots, { recursive: true });
const project = await fixture();
const release = Promise.withResolvers<void>();
const held = Promise.withResolvers<void>();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async ({ prompt }, emit) => {
    emit({ type: "status", value: "running" });
    await (prompt.includes("light theme") ? held : release).promise;
    emit({ type: "text", value: "Done." });
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  await page.getByRole("complementary", {name: "Threads"}).waitFor();
  await page.keyboard.press("Control+,");
  await page.getByRole("button", {name:"Labs",exact:true}).click();
  await page.getByRole("switch", {name:"Thread groups",exact:true}).click();
  await page.keyboard.press("Escape");
  const bar = page.getByRole("complementary", { name: "Threads" });
  const row = (title: string) => bar.locator(".tb-row", { hasText: title });
  const group = (name: string) =>
    bar.locator(".tb-group", { has: page.locator(".tb-toggle", { hasText: name }) });
  const titles = (name: string) => group(name).locator(".tb-title").allInnerTexts();
  const menu = (name: string) => page.getByRole("menuitem", { name, exact: true }).click();
  const until = async (name: string, expected: string[]) => {
    const same = page.waitForFunction(
      ([name, expected]) =>
        [...document.querySelectorAll(".tb-group")].some(
          (node) =>
            node.querySelector(".tb-toggle .clip")?.textContent === name &&
            [...node.querySelectorAll(".tb-title")].map((title) => title.textContent).join() ===
              expected,
        ),
      [name, expected.join()] as const,
    );
    await same.catch(async () => {
      await page.screenshot({ path: join(shots, "failed.png") });
      assert.deepEqual(await titles(name), expected);
    });
  };
  // The drop targets for Pinned and Active appear when dragging starts and move the rows.
  const drag = async (from: Locator, to: Locator) => {
    const source = (await from.boundingBox())!;
    await page.mouse.move(source.x + 20, source.y + 8);
    await page.mouse.down();
    await page.mouse.move(source.x + 26, source.y + 12, { steps: 5 });
    await bar.locator(".tb-zone").first().waitFor();
    const target = (await to.boundingBox())!;
    await page.mouse.move(target.x + 40, target.y + 5, { steps: 8 });
    await page.mouse.up();
  };
  const [shortcuts, feed, dark, tags] = [
    "Add keyboard shortcuts",
    "Build the activity feed",
    "Refine dark mode",
    "Organize project tags",
  ];

  await row(shortcuts).click({ button: "right" });
  await menu("Add to Group…");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Group name" }).fill("Polish");
  await dialog.getByRole("button", { name: "Create group" }).click();
  await until("Polish", [shortcuts]);

  // Two at once join by picking the group.
  await row(feed)
    .locator(".tb-open")
    .click({ modifiers: ["Control"] });
  await row(dark)
    .locator(".tb-open")
    .click({ modifiers: ["Control"] });
  await row(dark).click({ button: "right" });
  await menu("Add to Group…");
  await page.screenshot({ path: join(shots, "1-add.png") });
  await dialog.getByRole("button", { name: "Polish" }).click();
  assert.equal((await titles("Polish")).length, 3);

  // The name and icon belong to the whole group.
  await group("Polish").getByRole("button", { name: "Options for Polish" }).click();
  await page.screenshot({ path: join(shots, "2-menu.png") });
  await menu("Edit Group…");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Finishing touches");
  await dialog.getByRole("button", { name: "Emoji", exact: true }).click();
  await dialog.locator(".pj-grid button").first().click();
  await page.screenshot({ path: join(shots, "3-edit.png") });
  await dialog.getByRole("button", { name: "Save" }).click();
  assert.equal(await group("Finishing touches").locator('.pj-icon[data-kind="emoji"]').count(), 1);

  // Dragging in, out and the whole group.
  const heading = group("Finishing touches").locator(".tb-toggle");
  await drag(row(tags).locator(".tb-open"), heading);
  await until("Finishing touches", [shortcuts, feed, dark, tags]);
  await page.screenshot({ path: join(shots, "4-group.png") });
  await row(dark).click({ button: "right" });
  await menu("Remove from Group");
  const members = [shortcuts, feed, tags];
  await until("Finishing touches", members);
  await drag(row(tags).locator(".tb-open"), row(dark));
  await until("Finishing touches", members.slice(0, 2));
  await bar.getByRole("button", { name: "Undo" }).click();
  await until("Finishing touches", members);
  await drag(row(tags).locator(".tb-open"), row(shortcuts));
  await until("Finishing touches", [tags, shortcuts, feed]);
  await bar.getByRole("button", { name: "Undo" }).click();
  await until("Finishing touches", members);
  await drag(heading, bar.locator(".tb-zone", { hasText: "Pinned" }));
  await group("Finishing touches").locator('[data-section="Pinned"]').first().waitFor();
  await bar.getByRole("button", { name: "Undo" }).click();
  await until("Finishing touches", members);

  // A running thread stays with its group, and the closed group shows it.
  await row(members[0]).locator(".tb-open").click();
  await page.getByRole("textbox", { name: "Message agent" }).fill("Go on");
  await page.keyboard.press("Enter");
  await group("Finishing touches").locator('.tb-row [data-status="Working"]').waitFor();
  await heading.click();
  // Under the pointer, the options take the place of the status.
  await page.mouse.move(700, 400);
  await heading.getByText("Working").waitFor();
  assert.deepEqual(await titles("Finishing touches"), [members[0]]);
  await page.screenshot({ path: join(shots, "5-closed.png") });
  await heading.click();
  release.resolve();

  // A new thread joins with its first message, a fork joins at once.
  await group("Finishing touches")
    .getByRole("button", { name: /^Options for/ })
    .click();
  await menu("New Thread in Group");
  await page.getByText("In group Finishing touches").waitFor();
  assert.equal((await titles("Finishing touches")).length, 3);
  await page.getByRole("textbox", { name: "Message agent" }).fill("Check the contrast");
  await page.keyboard.press("Enter");
  await row("Check the contrast").first().waitFor();
  assert.equal((await titles("Finishing touches")).length, 4);
  await row(dark).click({ button: "right" });
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") && !!response.request().postData()?.includes("Fork · "),
  );
  await menu("Fork Thread with Context");
  await until(dark, [dark, "Fork · " + dark]);
  await saved;

  await page.reload();
  await until(dark, [dark, "Fork · " + dark]);
  assert.equal((await titles("Finishing touches")).length, 4);
  await group(dark)
    .getByRole("button", { name: /^Options for/ })
    .click();
  await menu("Pin Group");
  await group(dark).locator('[data-section="Pinned"]').first().waitFor();
  await group(dark)
    .getByRole("button", { name: /^Options for/ })
    .click();
  await menu("Ungroup Threads");
  await group(dark).waitFor({ state: "detached" });
  await page.setViewportSize({ width: 1100, height: 824 });
  await page.screenshot({ path: join(shots, "6-end.png") });

  // A fork of a thread that works ends with its last whole reply.
  await row("Improve project search").locator(".tb-open").click();
  const sent = page.locator(".agent-chat .chat-bubble");
  const answers = page.locator(".agent-chat .answer");
  await answers.first().waitFor();
  const before = [await sent.count(), await answers.count()];
  await page.getByRole("textbox", { name: "Message agent" }).fill("Now the light theme");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Stop agent" }).waitFor();
  assert.equal(await sent.count(), before[0] + 1);
  await page.getByRole("button", { name: "Fork thread with context" }).click();
  await page.getByRole("button", { name: "Stop agent" }).waitFor({ state: "detached" });
  assert.deepEqual([await sent.count(), await answers.count()], before);
  assert.deepEqual(errors, []);
  console.log("Thread groups work. Screenshots: " + shots);
} finally {
  release.resolve();
  held.resolve();
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
