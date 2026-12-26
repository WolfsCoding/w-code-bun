// Run after build:web. The setting for the project order sorts the sidebar's folders and the project
// pickers, by hand too, and two clones of one repository are one project until they are kept apart.
// Screenshots go to the folder given, or artifacts/project-order.
import assert from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { chromium } from "playwright";
import { createThread } from "../../../src/app/state";
import { startHost } from "@w-code/server";
import { choose } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/project-order");
await mkdir(shots, { recursive: true });
const { git, ...project } = await worktreeFixture();
const orbit = await realpath(project.root);
const home = await realpath(project.profile);
const [clone, comet, nova] = ["orbit-two", "comet", "nova"].map((name) => join(home, name));
git("remote", "add", "origin", "https://github.com/Example/Orbit.git");
git("clone", "-q", orbit, clone);
// The same repository under another spelling of its address.
git("-C", clone, "remote", "set-url", "origin", "git@github.com:example/orbit.git");
for (const root of [comet, nova]) await mkdir(root);
{
  using db = new Database(project.database);
  const hour = 3600000;
  const now = Date.now();
  const state = (root: string, title: string, made: number, said: number) => ({
    ...JSON.parse(db.query<{ data: string }, []>("SELECT data FROM projects").get()!.data),
    current: null,
    threads: [
      {
        ...createThread("codex", { project: root }),
        title,
        createdAt: now - made * hour,
        updated: now - said * hour,
        messages: [{ role: "user", text: title, createdAt: now - said * hour }],
      },
    ],
  });
  const rows = [
    [orbit, state(orbit, "Search in orbit", 9, 8)],
    [clone, state(clone, "Try it in the clone", 3, 3)],
    [comet, state(comet, "Launch the comet", 7, 1)],
    [nova, state(nova, "Brighten nova", 5, 5)],
  ] as const;
  // An old profile lists the folder that was written last first.
  for (const [root, data] of rows.toReversed())
    db.run("INSERT OR REPLACE INTO projects VALUES (?,?)", [root, JSON.stringify(data)]);
}
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async (_, emit) => emit({ type: "text", value: "Done." }),
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  const bar = page.getByRole("complementary", { name: "Threads" });
  const folders = bar.locator(".tb-group");
  const names = () => folders.locator(".tb-toggle > .clip").allTextContents();
  const folder = (name: string) =>
    folders.filter({ has: page.locator(".tb-toggle > .clip", { hasText: new RegExp(`^${name}$`) }) });
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  await bar.locator(".tb-list").click({ button: "right", position: { x: 100, y: 450 } });
  await page.getByText("Project Folders", { exact: true }).click();
  await folder("orbit").getByText("Try it in the clone").waitFor();
  // The clone's message from three hours ago counts for the group, before nova and after comet.
  assert.deepEqual(await names(), ["comet", "orbit", "nova"]);
  assert.equal(await folder("orbit").locator(".tb-row").count(), 2);
  await shot("grouped");
  // A closed folder says how many threads it holds.
  await folder("orbit").locator(".tb-toggle").click();
  assert.equal(await folder("orbit").locator(".tb-total").textContent(), "2");
  await folder("orbit").locator(".tb-toggle").click();

  // A new thread and the filter know both folders.
  await folder("orbit").getByLabel("Project options").click();
  await page.getByText("New Thread in orbit…", { exact: true }).click();
  await page.getByRole("menuitem", { name: clone, exact: true }).waitFor();
  await shot("which-folder");
  await page.keyboard.press("Escape");
  await bar.getByRole("button", { name: "Projects", exact: true }).click();
  const options = page.getByRole("listbox", { name: "Projects" }).getByRole("option");
  assert.deepEqual(
    (await options.allTextContents()).map((text) => text.replace(/^[A-Z]{2}/, "")),
    ["Add project", "All projects", "comet", "orbit", "nova"],
  );
  await options.filter({ hasText: "orbit" }).click();
  await folder("comet").waitFor({ state: "detached" });
  assert.equal(await bar.locator("[data-thread]").count(), 2);
  await bar.getByRole("button", { name: "Projects: orbit", exact: true }).click();
  await options.filter({ hasText: "All projects" }).click();

  const dialog = page.getByRole("dialog", { name: "Settings" });
  const order = async (value: string) => {
    await page.keyboard.press("Control+,");
    await dialog.getByRole("button", { name: "General", exact: true }).click();
    await choose(dialog.getByLabel("Project order", { exact: true }), value);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
  };
  await order("created_at");
  assert.deepEqual(await names(), ["orbit", "nova", "comet"]);
  assert.equal(await folder("orbit").locator(".tb-toggle").getAttribute("draggable"), "false");
  await order("manual");
  // Nothing was placed by hand yet, so they are in the order they were added.
  assert.deepEqual(await names(), ["orbit", "comet", "nova"]);
  await folder("nova").locator(".tb-toggle").hover();
  await page.mouse.down();
  const target = (await folder("orbit").boundingBox())!;
  await page.mouse.move(target.x + 60, target.y + 30, { steps: 4 });
  await page.mouse.move(target.x + 60, target.y + 6, { steps: 4 });
  await page.locator('.tb-group[data-drop="before"]').waitFor();
  await shot("dragging");
  await page.mouse.up();
  assert.deepEqual(await names(), ["nova", "orbit", "comet"]);
  await folder("orbit").getByLabel("Project options").click();
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      response.request().postDataJSON()[0].threadbar.projects?.[1] === comet,
  );
  await page.getByText("Move Down", { exact: true }).click();
  assert((await saved).ok());
  assert.deepEqual(await names(), ["nova", "comet", "orbit"]);
  await folder("orbit").getByLabel("Project options").click();
  assert(await page.getByRole("menuitem", { name: "Move Down" }).isDisabled());
  await shot("menu");
  await page.keyboard.press("Escape");
  await page.reload();
  await folder("orbit").getByText("Try it in the clone").waitFor();
  assert.deepEqual(await names(), ["nova", "comet", "orbit"]);

  // Settings edit both folders together, or one of them.
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const pick = async (name: string) => {
    await page.keyboard.press("Control+,");
    await button("Projects").click();
    await dialog.locator(".pj-pick").getByText(name, { exact: true }).click();
  };
  const action = page.getByRole("dialog", { name: /^(Add|Edit) Action$/ });
  const addAction = async (name: string) => {
    await button("Add").click();
    await action.getByLabel("Name", { exact: true }).fill(name);
    await action.getByLabel("Command", { exact: true }).fill("exit");
    await action.getByLabel("Name", { exact: true }).press("Enter");
    await action.waitFor({ state: "detached" });
  };
  const checkout = dialog.getByRole("combobox", { name: "Checkout scope" });
  const start = dialog.getByRole("combobox", { name: "Default workspace" });
  await pick("orbit");
  await button("Remove all entries").waitFor();
  await shot("checkouts");
  await addAction("Both");
  await button("Edit Both").waitFor();
  await choose(start, "worktree");
  await choose(checkout, clone);
  await button("Edit Both").waitFor();
  await button("Remove checkout").waitFor();
  assert.equal(await start.innerText(), "New worktree");
  await addAction("Clone only");
  await button("Edit Clone only").waitFor();
  await choose(start, "checkout");
  await shot("one-checkout");
  await choose(checkout, "device");
  await dialog.getByText("Different actions across checkouts").waitFor();
  assert.equal(await start.innerText(), "Mixed");
  await shot("mixed");
  await button("Mixed across selected checkouts. Show where this value comes from").first().click();
  const chains = page.getByRole("dialog", { name: "Where Workspace comes from" });
  await shot("mixed-values");
  await chains.locator("section", { hasText: "orbit-two" }).getByRole("button").click();
  await chains.waitFor({ state: "detached" });
  await dialog.getByText("Current checkout", { exact: true }).waitFor();
  await addAction("Again");
  await button("Reset Add action").click();
  await dialog.getByText("No actions configured.").waitFor();
  await button("Close").click();

  // Kept apart, every folder is its own project again, in the same place. One folder can have a
  // rule of its own, and joins the other once that has the same one.
  const rule = async (root: string, value: string) => {
    await page.keyboard.press("Control+,");
    await button("Projects").click();
    await dialog.locator(".pj-pick", { hasText: "orbit" }).first().waitFor();
    const own = dialog.locator(".pj-pick").getByText(root, { exact: true });
    // In a group the first folder is the one that is listed.
    await ((await own.count()) ? own : dialog.locator(".pj-pick").getByText("orbit")).first().click();
    await choose(dialog.getByLabel(`Grouping rule for ${root} on Local`, { exact: true }), value);
    await button("Close").click();
  };
  const apart = ["nova", "comet", "orbit", "orbit-two"];
  await rule(clone, "separate");
  await folder("orbit-two").waitFor();
  assert.deepEqual(await names(), apart);
  await page.keyboard.press("Control+,");
  await dialog.getByRole("button", { name: "General", exact: true }).click();
  await dialog.getByRole("switch", { name: "Project grouping" }).click();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  assert.deepEqual(await names(), apart);
  await rule(clone, "repository");
  assert.deepEqual(await names(), apart);
  await rule(orbit, "repository");
  await folder("orbit-two").waitFor({ state: "detached" });
  await rule(clone, "inherit");
  await folder("orbit-two").waitFor();
  assert.deepEqual(await names(), apart);
  await page.keyboard.press("Control+,");
  await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
  await dialog.getByRole("button", { name: "Light", exact: true }).click();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await shot("apart-light");
  await page.setViewportSize({ width: 830, height: 660 });
  await shot("apart-narrow");
  assert.deepEqual(errors, []);
  console.log("Project order passed. Screenshots in " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
