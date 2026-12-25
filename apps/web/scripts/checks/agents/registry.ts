import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { fakeSource, withoutClis } from "@w-code/agents/fixtures/source";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Finds an agent in a local copy of the ACP Registry, adds it, signs in to it,
// talks to it, updates it and removes it. The agents are fake ones and the home folder is an empty one.
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const home = join(project.profile, "home");
await mkdir(home);
const browser = await chromium.launch();
withoutClis(home);
const source = fakeSource();
const start = () =>
  startHost({
    ...project,
    assets: repoPath("dist"),
    prices: async () => ({}),
    cliSource: source.redirect,
  });
let host = start();
const errors: string[] = [];
const page = await browser.newPage({ viewport: { width: 1550, height: 900 }, colorScheme: "dark" });
page.on("pageerror", (error) => errors.push(error.message));
page.setDefaultTimeout(10000);
const shot = async (name: string) => {
  if (!shots) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
};
const theme = (name: string) =>
  page.evaluate((name) => document.querySelector(".workbench")!.setAttribute("data-theme", name), name);
const settings = page.getByRole("dialog", { name: "Settings" });
const row = settings.locator(".pref-provider").filter({ hasText: "Parrot" });
const finder = page.getByRole("dialog", { name: "Find agents" });
const log = page.getByRole("log", { name: "Conversation" });
async function providers() {
  await tip(page, "Settings").click();
  await settings.getByRole("button", { name: "Providers", exact: true }).click();
}
async function send(text: string) {
  await page.getByLabel("Message agent").fill(text);
  await page.getByLabel("Message agent").press("Enter");
}
try {
  await page.goto(host.url);
  await providers();
  await settings.getByRole("button", { name: "Find agents…" }).click();
  const items = finder.getByRole("list", { name: "Agents" }).getByRole("listitem");
  await items.filter({ hasText: "Parrot" }).waitFor();
  // OpenCode is built in, and the fourth agent needs a tool W Code doesn't have.
  assert.equal(await items.count(), 3);
  await shot("find");
  const search = finder.getByRole("searchbox", { name: "Search the ACP Registry" });
  await search.fill("nothing like it");
  await finder.getByText("No compatible agents found").waitFor();
  await search.fill("glitters");
  await finder.getByRole("button", { name: "Add Magpie" }).click();
  await finder.getByRole("alert").getByText("not the file the ACP Registry names").waitFor();
  await shot("find-refused");
  await search.fill("");
  await finder.getByRole("button", { name: "Add Parrot" }).click();
  const added = finder.getByRole("button", { name: "Added Parrot" });
  await added.waitFor();
  assert.ok(await added.isDisabled());
  await shot("find-added");
  await theme("light");
  await shot("find-light");
  await page.setViewportSize({ width: 620, height: 760 });
  await shot("find-narrow");
  await theme("midnight");
  await page.setViewportSize({ width: 1550, height: 900 });
  await finder.getByRole("button", { name: "Close", exact: true }).click();

  await row.getByText("1.0.0").waitFor();
  await row.getByRole("button", { name: "CLI… Parrot" }).click();
  const cli = page.getByRole("dialog", { name: "Parrot CLI" });
  await cli.getByRole("button", { name: "Sign in with Example" }).click();
  await cli.getByText("Done.").waitFor();
  await cli.getByRole("link", { name: "https://agents.example/login" }).waitFor();
  await shot("sign-in");
  await cli.getByRole("button", { name: "Close", exact: true }).click();
  await row.getByRole("button", { name: "Edit Parrot" }).click();
  await page.getByText("installed it from the ACP Registry").waitFor();
  await shot("edit");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.keyboard.press("Escape");

  async function ask() {
    await tip(page, "New Thread").first().click();
    await tip(page, "Select agent and model").click();
    const picker = page.getByRole("dialog", { name: "Choose model" });
    const rail = picker.getByRole("toolbar", { name: "Providers" });
    await rail.getByRole("button", { name: "Parrot", exact: true }).click();
    await picker.getByRole("option").filter({ hasText: "Large" }).click();
    await page.keyboard.press("Escape");
    await send("How are you?");
    await log.getByText("new with model large").waitFor();
  }
  await ask();
  await shot("thread");

  // The registry has a new version by the next start.
  source.registry.version = "1.1.0";
  await host.close();
  host = start();
  await page.goto(host.url);
  await providers();
  await row.getByText("1.1.0 is available").waitFor();
  await row.getByRole("button", { name: "Update… Parrot" }).click();
  await cli.getByRole("button", { name: "Update Parrot to 1.1.0" }).click();
  await cli.getByText("Installed Parrot 1.1.0.").waitFor();
  await cli.getByText("Done.").waitFor();
  await shot("update");
  await cli.getByRole("button", { name: "Close", exact: true }).click();
  await row.getByText("1.1.0", { exact: false }).waitFor();
  await page.keyboard.press("Escape");
  await ask();

  await providers();
  await row.getByRole("button", { name: "Remove Parrot" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Remove Parrot?" });
  await confirm.getByText("the downloaded program are deleted").waitFor();
  await confirm.getByRole("button", { name: "Remove agent" }).click();
  await row.waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("ACP Registry verified.");
} catch (error) {
  await shot("failed");
  throw error;
} finally {
  await browser.close();
  await host.close();
  source.stop();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 10 });
}
