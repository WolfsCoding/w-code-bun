// Run after build:web. Actions a repository shares in its w.json: nothing runs before the user
// allowed it, and a change asks again. Pass a folder for screenshots.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { choose } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
const { root } = project;
const setup = {
  name: "Set up",
  command: "echo first> first.txt && echo Ready for work",
  icon: "configure",
  runOnWorktreeCreate: true,
  async: false,
};
const status = { name: "Status", command: "echo ran> status.txt && echo All good", icon: "test" };
const share = (scripts: object[]) => Bun.write(join(root, "w.json"), JSON.stringify({ scripts }));
await share([setup, status]);
const host = startHost({ ...project, assets: repoPath("dist"), terminal: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 900 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("alertdialog");
  const output = (text: string) =>
    page.locator(".term-session .xterm-rows").getByText(text).filter({ visible: true }).first();
  async function create(name: string) {
    await page.locator('[data-tip="Manage Worktrees"]').click();
    await page.locator(".wt-new").click();
    await choose(page.getByLabel("Base branch"), "release");
    await page.getByLabel("New branch", { exact: true }).fill(name);
    await button("Create and Open").click();
    await page.locator("dialog.worktrees").waitFor({ state: "detached" });
    const trees = project.git("worktree", "list", "--porcelain").split("\n\n");
    const tree = trees.find((text) => text.endsWith("refs/heads/" + name))!.split("\n")[0];
    return realpath(tree.slice("worktree ".length));
  }
  const runStatus = async () => {
    await button("Project actions").click();
    await page.getByRole("menuitem", { name: "Status", exact: true }).click();
  };
  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();

  // Refused: the worktree opens and nothing ran in it.
  const refused = await create("w/refused");
  await dialog.getByText(setup.command).waitFor();
  await dialog.getByText("Runs in every new worktree and holds messages until it succeeds").waitFor();
  assert.equal(await dialog.getByText("Status", { exact: true }).count(), 0);
  await page.getByText("This worktree is being set up.").waitFor();
  assert.ok(!existsSync(join(refused, "first.txt")));
  await shot("ask");
  await button("Not Now").click();
  await page.getByText("This worktree is being set up.").waitFor({ state: "detached" });
  assert.equal(await page.locator(".term-tabs").count(), 0);
  assert.ok(!existsSync(join(refused, "first.txt")));

  // Allowed: it runs, and the next worktree does not ask again.
  const allowed = await create("w/allowed");
  await button("Allow and Run").click();
  await output("Ready for work").waitFor();
  assert.ok(existsSync(join(allowed, "first.txt")));
  const next = await create("w/next");
  await output("Ready for work").waitFor();
  assert.equal(await dialog.count(), 0);
  assert.ok(existsSync(join(next, "first.txt")));

  // The command changes while its dialog is open, so the one on screen cannot be allowed.
  await share([{ ...setup, command: "echo second> second.txt" }, status]);
  const changed = await create("w/changed");
  await dialog.getByText("echo second> second.txt").waitFor();
  await share([{ ...setup, command: "echo third> third.txt" }, status]);
  await button("Allow and Run").click();
  await dialog.getByText("w.json changed in the meantime.").waitFor();
  assert.ok(await button("Allow and Run").isDisabled());
  await shot("changed");
  await button("Not Now").click();
  assert.ok(!existsSync(join(changed, "second.txt")) && !existsSync(join(changed, "third.txt")));

  // Picked by hand it asks too.
  await runStatus();
  await dialog.getByText(status.command).waitFor();
  await button("Not Now").click();
  await dialog.waitFor({ state: "detached" });
  assert.ok(!existsSync(join(changed, "status.txt")));
  await runStatus();
  await button("Allow and Run").click();
  await output("All good").waitFor();
  assert.ok(existsSync(join(changed, "status.txt")));

  await button("Project actions").click();
  await page.getByRole("menuitem", { name: "Edit actions…" }).click();
  await button("Revoke approval of Status").waitFor();
  await button("Approve Set up").scrollIntoViewIfNeeded();
  await shot("settings");
  await button("Revoke approval of Status").click();
  await button("Approve Status").click();
  await button("Revoke approval of Status").waitFor();

  // Imported, an action is the user's own and the menu offers what is left.
  await button("Import scripts").click();
  await shot("import");
  await page.getByRole("menuitem", { name: /^Status/ }).click();
  await button("Edit Status").waitFor();
  await page.getByText("Your action with this name replaces it").waitFor();
  await button("Import scripts").click();
  await page.getByRole("menuitem", { name: /^Set up/ }).waitFor();
  assert.equal(await page.getByRole("menuitem").count(), 1);
  await page.keyboard.press("Escape");
  await Bun.write(join(root, "w.json"), "{");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByText("w.json is not valid JSON.").scrollIntoViewIfNeeded();
  await page.getByText("w.json is invalid", { exact: true }).waitFor();
  await shot("problem");
  assert.deepEqual(errors, []);
  console.log(
    "Verified that shared commands ask first, ask again after a change, and never run before.",
  );
} catch (error) {
  if (shots)
    await browser
      .contexts()[0]
      ?.pages()[0]
      ?.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
