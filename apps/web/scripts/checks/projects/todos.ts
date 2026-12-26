// Run after build:web. The title bar's project picker, the bar on the left and the todos of two
// projects. Nothing calls GitHub or a provider. Screenshots go to the folder given, or
// artifacts/todos.
import assert from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium, type Locator } from "playwright";
import { startHost } from "@w-code/server";
import type { State } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { choose } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/todos");
await mkdir(shots, { recursive: true });
const project = await fixture();
const comet = join(await realpath(project.profile), "comet");
await mkdir(comet, { recursive: true });
await Bun.write(join(comet, "README.md"), "# Comet\n");
const working = Promise.withResolvers<void>();
const options: Parameters<typeof startHost>[0] = {
  database: project.database,
  assets: repoPath("dist"),
  terminal: true,
  run: async ({ ask }, emit) => {
    await working.promise;
    await ask!({ id: "push", name: "Bash", detail: "git push" });
    emit({ type: "text", value: "The login no longer loops." });
  },
};
let host = startHost(options);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 850 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const name of ["pulls", "issueList"])
    await page.route("**/api/" + name, (route) =>
      route.fulfill({ status: 400, body: "GitHub is off in this test." }),
    );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const bar = page.locator(".threadbar");
  const pages = page.getByRole("navigation", { name: "Pages" });
  const nav = (name: string) => pages.getByRole("button", { name, exact: true });
  const todos = page.getByRole("region", { name: "Todos" });
  const lane = (name: string) => todos.getByRole("region", { name, exact: true });
  const titles = (scope: Locator) => scope.locator(".todo-title").allInnerTexts();
  const card = (title: string) => todos.getByRole("listitem").filter({ hasText: title });
  const details = todos.getByRole("complementary", { name: "Todo details" });
  const add = todos.getByLabel("New todo");
  const button = (name: string | RegExp) => todos.getByRole("button", { name, exact: true });
  const composer = page.getByLabel("Message agent");
  const switcher = page.locator(".wc-project");
  const picker = page.getByRole("dialog", { name: "Switch project" });
  const current = () => pages.locator('[aria-current="page"]').getAttribute("aria-label");
  const shot = async (name: string) => {
    await page.mouse.move(700, 840);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  async function switchTo(name: string) {
    await switcher.click();
    await picker.getByRole("option").filter({ hasText: name }).click();
    await picker.waitFor({ state: "detached" });
    await page.locator(".wc-project .clip").getByText(name, { exact: true }).waitFor();
  }
  await bar.getByText("Improve project search", { exact: true }).waitFor();
  assert.equal(await switcher.innerText().then((text) => text.split("\n").at(-1)), "orbit");
  assert.equal(await current(), "Threads");
  assert.equal(await bar.getByRole("button", { name: /^(Issues|Pull Requests)$/ }).count(), 0);
  await shot("threads");

  // Threads folds and opens the thread bar while no page covers the workbench.
  await nav("Threads").click();
  await bar.waitFor({ state: "hidden" });
  await nav("Threads").click();
  await bar.waitFor();

  await nav("Todos").click();
  assert.equal(await current(), "Todos");
  await todos.getByText("Nothing in progress. Add a todo above to get going.").waitFor();
  await shot("empty");
  const [notes, login, icons] = ["Write the release notes", "Fix the login loop", "Try the new icons"];
  for (const title of [notes, login, icons]) {
    await add.fill(title);
    await add.press("Enter");
  }
  assert.deepEqual(await titles(lane("Up next")), [notes, login, icons]);

  // The details hold everything else, and closing them goes back to the card.
  await button(login).click();
  await details.getByLabel("Notes", { exact: true }).fill("It loops after the token expires.");
  await choose(details.getByLabel("Priority", { exact: true }), "high");
  for (const step of ["Reproduce it", "Refresh the token"]) {
    await details.getByLabel("New step").fill(step);
    await details.getByLabel("New step").press("Enter");
  }
  await shot("details");
  await page.keyboard.press("Escape");
  await details.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), login);

  // Dragging orders a lane and changes the status.
  await card(icons).dragTo(card(notes), { targetPosition: { x: 40, y: 3 } });
  assert.deepEqual(await titles(lane("Up next")), [icons, notes, login]);
  await card(icons).dragTo(card(notes), { targetPosition: { x: 40, y: 60 } });
  assert.deepEqual(await titles(lane("Up next")), [notes, icons, login]);
  await card(login).dragTo(lane("In progress"));
  assert.deepEqual(await titles(lane("In progress")), [login]);
  await card(login).getByLabel("Reproduce it").click();
  await card(login).getByRole("img", { name: "1 of 2 steps done" }).waitFor();

  // The keyboard reaches every status through the menu. A blocked todo asks for the reason.
  await button(notes).focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitemradio", { name: "Blocked" }).click();
  await details.getByLabel("Waiting for").waitFor();
  await page.keyboard.type("the version number");
  await page.keyboard.press("Escape");
  await lane("Blocked").getByText("Waiting for the version number").waitFor();

  // A thread started from a todo takes its text along, and the card follows the agent.
  await button("Start a thread: " + login).click();
  await composer.waitFor();
  assert.equal(
    await composer.inputValue(),
    login + "\n\nIt loops after the token expires.\n\n- Refresh the token",
  );
  assert.equal(await current(), "Threads");
  await nav("Todos").click();
  await card(login).getByText("Message not sent yet").waitFor();
  await button(/^Message not sent yet/).click();
  await composer.press("Enter");
  await nav("Todos").click();
  await card(login).getByText("Agent is working").waitFor();
  assert.equal(await button("1 needs you").count(), 0);
  working.resolve();
  await card(login).getByText("Needs your approval").waitFor();
  await button("1 needs you").click();
  await shot("needs-you");
  await button("1 needs you").click();
  await button("Needs your approval. Open thread: " + login).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByText("The login no longer loops.", { exact: true }).waitFor();
  await nav("Todos").click();
  await card(login).getByText("Agent finished").waitFor();
  await button("To review: " + login).click();
  assert.deepEqual(await titles(lane("In review")), [login]);
  assert.equal(await button("1 needs you").count(), 0);
  await lane("In review")
    .getByRole("button", { name: "Mark done: " + login })
    .last()
    .click();
  assert.deepEqual(await titles(lane("Done")), [login]);
  await button(`Start “${icons}”`).click();
  assert.deepEqual(await titles(lane("In progress")), [icons]);

  // The page stays open across projects and each project has its own todos.
  await switcher.click();
  await shot("picker");
  await picker.getByRole("option", { name: "Add project" }).click();
  const folder = page.getByRole("combobox", { name: "Add project", exact: true });
  await folder.fill(comet);
  const added = page.waitForResponse((response) => response.url().endsWith("/api/addProject"));
  await folder.press("Enter");
  assert((await added).ok());
  await page.locator(".wc-project .clip").getByText("comet", { exact: true }).waitFor();
  await nav("Todos").click();
  await add.fill("Plan the launch");
  await add.press("Enter");
  assert.deepEqual(await titles(todos), ["Plan the launch"]);
  await switchTo("orbit");
  assert.equal(await current(), "Todos");
  await card(icons).waitFor();
  assert.equal(await card("Plan the launch").count(), 0);
  await switchTo("comet");
  await card("Plan the launch").waitFor();

  // The thread bar never hides the project that was switched to.
  await bar.getByRole("button", { name: "Projects", exact: true }).click();
  await page.getByRole("dialog", { name: "Projects" }).getByRole("option", { name: "comet" }).click();
  await switchTo("orbit");
  await bar.getByRole("button", { name: "Projects: orbit", exact: true }).waitFor();

  const saved = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/persist")) return false;
    const state = response.request().postDataJSON()[0] as State;
    return Object.values(state.todos ?? {}).flat().length === 3;
  });
  await button(icons).click();
  await details.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  assert((await saved).ok());
  await details.waitFor({ state: "detached" });

  // The other pages share the space with the terminal, and so do the todos.
  await page.keyboard.press("Control+j");
  await page.locator(".term-panel").waitFor();
  const [list, drawer, side, rail] = await Promise.all(
    [todos, page.locator(".term-panel"), page.locator(".sidebar-host"), pages].map((part) =>
      part.boundingBox(),
    ),
  );
  assert(list && drawer && side && rail);
  assert(rail.x + rail.width < side.x && side.x + side.width < list.x);
  assert.equal(drawer.x, list.x);
  assert(list.height > 200 && list.y + list.height <= drawer.y);
  await shot("terminal");
  await page.keyboard.press("Control+j");
  for (const name of ["Pull Requests", "Issues"]) {
    await nav(name).click();
    await page.getByText("GitHub is off in this test.").waitFor();
    assert.equal(await current(), name);
    assert.equal(await todos.count(), 0);
  }
  await nav("Threads").click();
  assert.equal(await current(), "Threads");

  await host.close();
  host = startHost(options);
  await page.goto(host.url);
  await switcher.waitFor();
  await switchTo("orbit");
  await nav("Todos").click();
  await lane("Blocked").getByText("Waiting for the version number").waitFor();
  assert.deepEqual(await titles(lane("Blocked")), [notes]);
  assert.deepEqual(await titles(lane("Done")), [login]);
  await button("Clear done").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await lane("Done").getByText("Nothing done yet.").waitFor();
  assert.deepEqual(await titles(todos), [notes]);

  await page.setViewportSize({ width: 620, height: 700 });
  await shot("narrow");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await nav("Threads").click();
  await nav("Threads").click();
  await bar.waitFor({ state: "hidden" });
  // A thread without files fills the space between the two bars.
  const [chat, edge] = [await page.locator("main > .right").boundingBox(), await pages.boundingBox()];
  assert(chat && edge && chat.x > edge.x + edge.width);
  await shot("narrow-threads");
  assert.deepEqual(errors, []);
  console.log("Project picker, left bar and todos checks passed. Screenshots: " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
