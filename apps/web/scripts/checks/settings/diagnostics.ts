// Run after build:web. A turn, a request and the page fail with a made-up secret in their messages.
// The diagnostics report names all three, and neither it nor the log holds the secret.
// Screenshots go to the folder given, or artifacts/diagnostics.
import { chromium } from "playwright";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/diagnostics");
await mkdir(shots, { recursive: true });
const project = await fixture();
const secret = "sk-made-up-hunter2";
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async () => {
    throw Error("The provider refused " + secret);
  },
});
const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)", secret], {
  stdio: ["ignore", "ignore", "ignore"],
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 1000 },
    locale: "en-US",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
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
  await page
    .locator(".threadbar")
    .getByRole("button", { name: "Improve project search", exact: true })
    .click();
  await page.getByLabel("Message agent").fill("Use the password " + secret);
  await page.keyboard.press("Enter");
  await page
    .getByText("The provider refused " + secret)
    .first()
    .waitFor();
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/pageError")),
    page.evaluate((secret) => {
      setTimeout(() => {
        throw TypeError("Cannot open " + secret);
      });
    }, secret),
  ]);
  assert.deepEqual(errors, ["Cannot open " + secret]);
  await page.evaluate(
    (secret) =>
      fetch("/api/projectImage", {
        method: "POST",
        headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
        body: JSON.stringify([secret, secret]),
      }),
    secret,
  );

  const settings = page.getByRole("dialog", { name: "Settings" });
  await page.keyboard.press("Control+,");
  await settings.getByRole("button", { name: "Maintenance", exact: true }).click();
  await settings.getByRole("button", { name: "View diagnostics", exact: true }).click();
  await settings.getByRole("region", { name: "Process list" }).getByText(String(child.pid)).waitFor();
  const events = settings.getByRole("region", { name: "Event list" });
  await events.getByText("Codex turn failed").waitFor();
  await events.getByText("The window hit an error").waitFor();
  await events.getByText("The request projectImage was refused or failed").waitFor();
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  await settings.getByRole("heading", { name: "Report a problem" }).scrollIntoViewIfNeeded();
  await shot("01-maintenance");
  await events.scrollIntoViewIfNeeded();
  await shot("02-events");

  await settings.getByRole("button", { name: "Copy report", exact: true }).click();
  await settings.getByText("Copied the report.").waitFor();
  const copied = (await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r\n", "\n");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    settings.getByRole("button", { name: "Save report", exact: true }).click(),
  ]);
  assert.equal(file.suggestedFilename(), "w-code-report.txt");
  const saved = await readFile(await file.path(), "utf8");
  assert.equal(copied, saved);
  await Bun.write(join(shots, "report.txt"), saved);
  for (const part of ["Processes: ", "TypeError", String(child.pid), "projectImage"])
    assert(saved.includes(part), part);
  const logs = join(project.profile, "logs");
  const kept = await Promise.all(
    (await readdir(logs)).map((name) => readFile(join(logs, name), "utf8")),
  );
  assert.equal(kept.length, 1);
  for (const text of [saved, ...kept])
    for (const hidden of [secret, "hunter2", "password", project.profile, "orbit", "127.0.0.1"])
      assert(!text.includes(hidden), hidden);
  console.log("Diagnostics passed.");
} finally {
  await browser.close();
  child.kill();
  await host.close();
  await rm(project.profile, { recursive: true, force: true }).catch(() => {});
}
