import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { draftOf } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve("artifacts/add-project");
await mkdir(shots, { recursive: true });
const project = await fixture();
const profile = await realpath(project.profile);
const code = join(profile, "code");
for (const name of ["comet/lib", "cosmos", "nova"]) await mkdir(join(code, name), { recursive: true });
await Bun.write(join(code, "comet/README.md"), "# Comet\n");
await Bun.write(join(profile, ".gitconfig"), "[user]\n\tname = Test\n\temail = test@example.com\n");
process.env.HOME = profile;
const picked = join(profile, "picked");
await mkdir(picked);
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  windows: false,
  chooseFolder: async () => picked,
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 850 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await fetch(host.origin + "/api/preferences", {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(["device", { addProjectFolder: code }]),
  });
  let account: string | undefined;
  await page.route("**/api/sourceControl", (route) =>
    route.fulfill({ json: { git: "2.50.0", gh: "2.80.0", account } }),
  );
  await page.goto(host.url);
  const dialog = page.getByRole("dialog", { name: "Add project", exact: true });
  const input = dialog.getByRole("combobox", { name: "Add project", exact: true });
  const option = (name: string | RegExp) => dialog.getByRole("option", { name });
  const names = () => dialog.locator('[role="option"] .clip').allInnerTexts();
  const active = () => dialog.locator('[aria-selected="true"]').allInnerTexts();
  const submit = dialog.locator(".pj-add-submit");
  const at = (name: string) =>
    page.locator(".crumbs").getByRole("button", { name, exact: true }).waitFor();
  const composer = page.getByLabel("Message agent");
  const shot = async (name: string) => {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const open = async () => {
    await page.keyboard.press("Control+o");
    await dialog.waitFor();
  };
  await at("orbit");

  // The first source is highlighted, typing filters, and GitHub says what it is missing.
  await open();
  await option(/Setup Required/).waitFor();
  assert.equal((await names()).length, 4);
  assert.match((await active())[0], /New project/);
  await shot("sources");
  await input.fill("clone");
  assert.equal((await names()).length, 2);
  await option(/GitHub repository/).click();
  await dialog.waitFor({ state: "detached" });
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings.locator(".pref-crumb").getByText("Source control & issues").waitFor();
  await settings.getByRole("button", { name: "Close", exact: true }).click();

  // Browsing starts in the folder from Settings. Tab completes, ".." goes up, Backspace and Esc
  // go back, and only the first view closes on Esc.
  account = "wolf";
  await open();
  await option(/Local folder/).click();
  await option("comet").waitFor();
  assert.deepEqual(await names(), ["..", "comet", "cosmos", "nova"]);
  assert.deepEqual(await active(), []);
  await shot("browse");
  const start = await input.inputValue();
  await input.press("End");
  assert.deepEqual(await active(), ["nova"]);
  assert.match(await submit.innerText(), /^Add\s+Ctrl\s+Enter$/);
  await input.fill(start + "c");
  await input.press("Tab");
  assert.equal(await input.inputValue(), start + "co");
  await input.press("m");
  await input.press("Tab");
  await option("lib").waitFor();
  assert.equal(await input.inputValue(), join(code, "comet") + start.at(-1));
  await option("..").click();
  await option("nova").waitFor();
  assert.equal(await input.inputValue(), start);
  await input.press("Escape");
  await option(/Local folder/).waitFor();
  await input.press("Escape");
  await dialog.waitFor({ state: "detached" });

  // Enter with nothing highlighted adds the typed folder and creates one that is missing.
  await open();
  await input.fill(join(code, "fresh", "app"));
  await dialog.getByText("Press Enter to create this folder and add it as a project.").waitFor();
  assert.match(await submit.innerText(), /^Create & Add/);
  await shot("create-folder");
  await input.press("Enter");
  await at("app");
  assert(existsSync(join(code, "fresh", "app")));

  // The system's own folder dialog is one click away.
  await open();
  await option(/Local folder/).click();
  await dialog.getByRole("button", { name: "Open in file manager" }).click();
  await at("picked");

  // A new project is a repository made from a name.
  await page.keyboard.press("Control+Shift+p");
  await page.getByRole("combobox", { name: "Type a command" }).fill("New project");
  await page.getByRole("option", { name: "New project", exact: true }).click();
  await input.fill("Star Map");
  await dialog.getByText("Creates " + join(profile, "projects", "star-map")).waitFor();
  await dialog.getByText("wolf/star-map").waitFor();
  const publish = option(/Create private repository on GitHub/);
  await publish.click();
  assert.equal(await publish.getAttribute("aria-checked"), "true");
  await shot("new-project");
  const published = page.waitForRequest("**/api/publishProject");
  await page.route("**/api/publishProject", (route) => route.fulfill({ json: "wolf/star-map" }));
  await input.press("Control+Enter");
  await at("Star Map");
  await published;
  await page.getByText("Created wolf/star-map on GitHub.").waitFor();
  const origin = join(profile, "projects", "star-map");
  assert(existsSync(join(origin, ".git")));

  // The project in the heading takes the unsent message along, to a new project too.
  const hero = page.locator(".chat-intro h1 button");
  await page.getByRole("heading", { name: /What should we build.*Star Map/ }).waitFor();
  await composer.fill("draw the stars");
  await hero.click();
  const picker = page.getByRole("dialog", { name: "Choose a project" });
  const listed = await picker.getByRole("option").allInnerTexts();
  assert.equal(listed[0].trim(), "Star Map");
  assert.equal(listed.at(-1)!.trim(), "Add project");
  await shot("heading-picker");
  await picker.getByRole("option", { name: "picked" }).click();
  await page.getByRole("heading", { name: /What should we build.*picked/ }).waitFor();
  assert.equal(await draftOf(composer), "draw the stars");
  assert.equal(await page.locator('.threadbar [data-section="Draft"]').count(), 0);
  await hero.click();
  await picker.getByRole("option", { name: "Add project" }).click();
  await option(/Git URL/).click();
  await shot("clone-url");
  await input.fill(origin);
  await input.press("Enter");
  await dialog.getByText("Select where to clone").waitFor();
  assert.equal(await input.inputValue(), join(code, "star-map"));
  await option("nova").click();
  await page.waitForFunction(
    (path) => document.querySelector<HTMLInputElement>(".pj-add input")!.value === path,
    join(code, "nova", "star-map"),
  );
  await input.press("Enter");
  await at("star-map");
  assert(existsSync(join(code, "nova", "star-map", "README.md")));
  assert.equal(await draftOf(composer), "draw the stars");

  // A failure stays in the dialog. A clone goes on after its dialog is closed.
  await page.route("**/api/findRepository", (route) =>
    route.request().postDataJSON()[0] === "wolf/atlas"
      ? route.fulfill({
          json: { name: "wolf/atlas", url: "https://github.com/wolf/atlas", clone: origin },
        })
      : route.fulfill({ status: 400, body: "GitHub could not find wolf/none." }),
  );
  const release = Promise.withResolvers<void>();
  await page.route("**/api/cloneProject", async (route) => {
    await release.promise;
    await route.continue();
  });
  await open();
  await option(/GitHub repository/).click();
  await input.fill("wolf/none");
  await input.press("Enter");
  await dialog.getByRole("alert").getByText("GitHub could not find wolf/none.").waitFor();
  await shot("lookup-failed");
  await input.fill("https://github.com/wolf/atlas");
  await input.press("Enter");
  await dialog.getByText("https://github.com/wolf/atlas").waitFor();
  await shot("destination");
  await input.fill(join(code, "atlas"));
  await input.press("Enter");
  await dialog.getByText(/^Cloning into/).waitFor();
  await shot("cloning");
  await input.press("Escape");
  await dialog.waitFor({ state: "detached" });
  release.resolve();
  await page.getByText("Added atlas.").waitFor();
  await at("star-map");
  await page.getByRole("button", { name: "All projects", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Projects", exact: true })
    .getByRole("option")
    .filter({ hasText: "atlas" })
    .waitFor();
  await page.keyboard.press("Escape");

  // Everything fits a narrow window.
  await page.setViewportSize({ width: 420, height: 560 });
  await open();
  await option(/GitHub repository/).waitFor();
  await shot("narrow");
  assert.deepEqual(errors, []);
  console.log("Add project passed. Screenshots: " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch(
    () => console.log("Fixture cleanup pending: " + project.profile),
  );
}
