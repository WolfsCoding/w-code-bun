import { strict as assert } from "node:assert";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { basic, fakeNetwork, memoryStore } from "@w-code/forges/fixtures";
import { fixture } from "@w-code/testing/fixture";
import { standIns } from "@w-code/testing/standIns";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. The real host signs in to fake services through the real Settings page.
// Nothing leaves this computer, and the tokens stay in memory.
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const { saved, secrets } = memoryStore();
const GITLAB = "glpat-secret-value";
const JIRA = "jira-secret-value";
const LINEAR = "lin_api_secret-value";
const { request, sent } = fakeNetwork({
  "https://git.acme.com": {
    authorization: "Bearer " + GITLAB,
    answer: (_, url) => (url.pathname === "/api/v4/user" ? { username: "sam" } : undefined),
  },
  "https://acme.atlassian.net": {
    authorization: basic("sam@acme.com", JIRA),
    answer: (_, url) =>
      url.pathname.endsWith("/project/search")
        ? { values: [{ key: "SHOP", name: "Shop" }] }
        : { accountId: "1", displayName: "Sam Rivers" },
  },
  "https://api.linear.app": {
    authorization: LINEAR,
    answer: () => ({
      data: {
        teams: {
          nodes: [
            { name: "Engineering", key: "ENG" },
            { name: "Support", key: "SUP" },
          ],
        },
        viewer: { name: "Sam Rivers" },
        organization: { urlKey: "acme" },
      },
    }),
  },
});
const options = { ...project, assets: repoPath("dist"), forges: { secrets, request } };
const browser = await chromium.launch();
await standIns(project.profile);
let host = startHost(options);
const errors: string[] = [];
const answers: string[] = [];
async function open(colorScheme: "dark" | "light") {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (/\/api\/(?!run|follow|taskEvents)/.test(response.url()))
      void response.text().then(
        (text) => answers.push(text),
        () => {},
      );
  });
  await page.goto(host.url);
  await tip(page, "Settings").waitFor();
  await page.evaluate(async (mode) => {
    await fetch("/api/preferences", {
      method: "POST",
      headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
      body: JSON.stringify(["device", { mode }]),
    });
  }, colorScheme);
  await page.reload();
  await tip(page, "Settings").waitFor();
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Source control & issues", exact: true }).click();
  return page;
}
try {
  let page = await open("dark");
  const row = (service: string) => page.locator("#pref-forge-" + service);
  const capture = async (name: string) => {
    if (!shots) return;
    await page.mouse.move(0, 0);
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((item) => item.finished)));
    await page.screenshot({ path: join(shots, name + ".png") });
  };
  await row("gitlab").getByText("on gitlab.com or your own server").waitFor();
  assert.deepEqual(await page.locator(".pref-page h2").allTextContents(), [
    "Repositories",
    "Version Control",
    "Source control providers",
    "Issue trackers",
    "Commits & pull requests",
  ]);
  const offer = row("gitlab").getByRole("switch");
  assert.equal(await offer.isChecked(), false);
  await offer.click();
  await page.getByLabel("Review guides", { exact: true }).click();
  await page.getByLabel("Review guide instructions", { exact: true }).fill("Explain tests first");
  await page.getByLabel("Review guide instructions", { exact: true }).blur();
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  await page.getByLabel("Follow pull request templates").click();
  await page.locator(".pref-scroll").evaluate((el) => (el.scrollTop = 0));
  await capture("settings-empty-dark");

  // A wrong token stays in the dialog with the reason. Nothing is saved.
  const gitlab = row("gitlab");
  await gitlab.getByLabel("Toggle GitLab details").click();
  assert.equal(await gitlab.getByLabel("Address").inputValue(), "https://gitlab.com");
  assert.equal(await gitlab.getByLabel("SSH host").count(), 0);
  await gitlab.getByLabel("Address").fill("http://git.acme.com");
  await gitlab.getByLabel("Personal access token").fill("wrong");
  await gitlab.getByRole("button", { name: "Save", exact: true }).click();
  await gitlab.getByText("Use an https address").waitFor();
  assert.deepEqual(sent, [], "an unprotected address gets no request");
  await gitlab.getByLabel("Address").fill("git.acme.com");
  await gitlab.getByRole("button", { name: "Save", exact: true }).click();
  await gitlab.getByText("GitLab did not accept this token.").waitFor();
  assert.equal(saved.size, 0);
  await capture("dialog-gitlab-dark");
  await gitlab.getByLabel("Personal access token").fill(GITLAB);
  await gitlab.getByRole("button", { name: "Save", exact: true }).click();
  await gitlab.getByText("Authenticated as").waitFor();
  await gitlab.getByLabel("Toggle GitLab details").click();
  const jira = row("jira");
  await jira.getByLabel("Toggle Jira details").click();
  await jira.getByLabel("Site").fill("acme");
  await jira.getByLabel("Email").fill("sam@acme.com");
  await jira.getByLabel("API token").fill(JIRA);
  await capture("dialog-jira-dark");
  await jira.getByLabel("API token").press("Enter");
  await jira.getByText("Connected as").waitFor();
  const linear = row("linear");
  await linear.getByLabel("Toggle Linear details").click();
  await linear.getByLabel("Personal API key").fill(LINEAR);
  await linear.getByLabel("Personal API key").press("Enter");
  await linear.getByText("Connected as").waitFor();
  await linear.locator("summary").first().click();
  await linear.getByLabel("Engineering", { exact: true }).first().check();
  await linear.getByLabel("Support", { exact: true }).first().check();
  await linear.getByText("Engineering, Support").waitFor();
  await capture("settings-signed-in-dark");
  assert.deepEqual([...saved.values()], [GITLAB, JIRA, LINEAR]);

  // The sign-ins survive a restart, and signing out deletes the token.
  await page.close();
  await host.close();
  host = startHost(options);
  page = await open("light");
  await row("jira").getByText("acme.atlassian.net").waitFor();
  assert.equal(await row("gitlab").getByRole("switch").isChecked(), true);
  assert.equal(
    await page.getByLabel("Review guide instructions", { exact: true }).inputValue(),
    "Explain tests first",
  );
  await row("linear").getByText("1 project linked").waitFor();
  await capture("settings-signed-in-light");
  await row("jira").getByLabel("Toggle Jira details").click();
  await row("jira").getByLabel("Disconnect Jira").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sign out", exact: true }).click();
  await row("jira").getByText("Not connected.").waitFor();
  assert.deepEqual([...saved.values()], [GITLAB, LINEAR]);

  // No token in an answer to the page, on the page, or in a file of the profile.
  const seen = [...answers, await page.content()];
  await page.close();
  await host.close();
  for (const file of await readdir(project.profile))
    if (file.startsWith("state.")) seen.push(await readFile(join(project.profile, file), "latin1"));
  assert.ok(seen.some((text) => text.includes("linear.app/acme")));
  for (const text of seen) assert.ok(!text.includes("secret-value"));
  assert.deepEqual(errors, []);
  console.log("Service sign-in verified.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
