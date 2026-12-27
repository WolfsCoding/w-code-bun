// Run after build:web. Settings shows what a made-up profile takes up. Each part asks before it is
// cleared, and threads, a draft and the project's files are the same afterwards.
// Screenshots go to the folder given, or artifacts/storage.
import { Database } from "bun:sqlite";
import { chromium } from "playwright";
import { existsSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, rm, utimes } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import { logTotals, sessionLogsAt } from "@w-code/agents/fixtures/session-logs";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/storage");
await mkdir(shots, { recursive: true });
const project = await fixture();
const profile = await realpath(project.profile);
const logs = await sessionLogsAt(profile, await realpath(project.root), Date.now());
// The host looks for leftovers in the system's temporary folder, so it gets one of its own.
const temporary = join(profile, "temporary");
const leftover = join(temporary, "wcb-images-left");
await mkdir(leftover, { recursive: true });
await Bun.write(join(leftover, "0.png"), new Uint8Array(3 * 1024 * 1024));
const old = new Date(Date.now() - 2 * 24 * 3600000);
await utimes(leftover, old, old);
await Bun.write(join(temporary, "someone-else.txt"), "not of the app");
const deleted = new Database(project.database);
deleted.run("CREATE TABLE deleted(data BLOB)");
deleted.run("INSERT INTO deleted VALUES(zeroblob(2000000))");
deleted.run("DROP TABLE deleted");
deleted.close();
const browser = await chromium.launch();
process.env.TEMP = process.env.TMP = process.env.TMPDIR = temporary;
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  logs,
  prices: async () => ({}),
  run: async () => {},
});
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 1000 }, locale: "en-US" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), providers: { codex: true, claude: true } },
    });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const settings = page.getByRole("dialog", { name: "Settings" });
  const usage = page.getByRole("dialog", { name: "Usage", exact: true });
  const rail = page.locator(".threadbar");
  const thread = () => rail.getByRole("button", { name: "Improve project search", exact: true });
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const totalIs = async (tokens: number) => {
    await page.keyboard.press("Control+u");
    await usage
      .getByRole("group", { name: "Usage metric" })
      .getByRole("button", { name: "Tokens", exact: true })
      .click();
    if (tokens)
      await usage
        .locator('.us-total[data-tip="' + tokens.toLocaleString("en-US") + ' tokens"]')
        .waitFor();
    await page.keyboard.press("Escape");
    await usage.waitFor({ state: "detached" });
  };

  await thread().click();
  await page.getByLabel("Message agent").fill("A draft to keep");
  const titles = (await rail.innerText()).split("\n").filter((line) => / /.test(line));
  await totalIs(logTotals.all);
  await page.evaluate(() =>
    fetch("/api/saveSecret", {
      method: "POST",
      headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
      body: JSON.stringify(["hunter2"]),
    }),
  );
  assert.equal((await readdir(join(profile, "secrets"))).length, 1);

  await page.keyboard.press("Control+,");
  await settings.getByRole("button", { name: "Maintenance", exact: true }).click();
  await settings.getByRole("button", { name: "View diagnostics", exact: true }).click();
  const button = (name: string) => settings.getByRole("button", { name: name + "…", exact: true });
  await button("Clear usage").waitFor();
  await settings.getByRole("heading", { name: "Storage", exact: true }).scrollIntoViewIfNeeded();
  await settings.locator("#pref-storage-temporary").scrollIntoViewIfNeeded();
  await shot("01-storage");

  const confirm = async (name: string, says: RegExp, picture?: string) => {
    await button(name).click();
    const question = page.getByRole("alertdialog");
    assert.match(await question.innerText(), says);
    if (picture) await shot(picture);
    await question.getByRole("button", { name: "Cancel", exact: true }).click();
    await question.waitFor({ state: "detached" });
    assert(await button(name).isEnabled());
    await button(name).click();
    await question.getByRole("button", { name, exact: true }).click();
    await question.waitFor({ state: "detached" });
  };
  await confirm("Clear usage", /from 5 sessions.*The logs themselves are not touched/s, "02-ask-usage");
  assert(await button("Clear usage").isDisabled());
  const size = statSync(project.database).size;
  await confirm("Compact", /Nothing you can see is deleted/, "03-ask-compact");
  assert(statSync(project.database).size < size);
  await confirm("Delete secrets", /deletes 1 private file/);
  assert.deepEqual(await readdir(join(profile, "secrets")), []);
  await confirm("Delete files", /deletes 1 folder/);
  assert(!existsSync(leftover));
  assert.equal(await readFile(join(temporary, "someone-else.txt"), "utf8"), "not of the app");
  await confirm("Clear log", /log of starts, turn results and errors/);
  await shot("04-cleared");
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });

  // The logs were left alone, so the usage comes back. The rest never went.
  await totalIs(logTotals.all);
  await page.reload();
  await thread().click();
  await page.getByText("A draft to keep", { exact: true }).first().waitFor();
  assert.deepEqual(
    (await rail.innerText()).split("\n").filter((line) => / /.test(line)),
    titles,
  );
  assert(existsSync(join(project.root, "src/search.ts")));
  assert.deepEqual(errors, []);
  console.log("Storage passed.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true }).catch(() => {});
}
