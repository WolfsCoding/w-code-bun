// Run after build:web. A made-up computer runs low on memory and disk space: the rail warns, leads to
// the processes and can be told to stay quiet. A process this script started is stopped there with the
// one under it. The chart shows made-up use, once the host's own was seen to arrive.
// Screenshots go to the folder given, or artifacts/resources.
import { chromium, type Page } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import type { ResourceSample } from "@w-code/diagnostics";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/resources");
await mkdir(shots, { recursive: true });
const project = await fixture();
const GB = 1024 ** 3;
const free = { memory: 0.4 * GB, disk: 300 * GB };
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async () => {
    throw Error("No agent runs here");
  },
  machine: {
    every: 100,
    memory: async () => ({ free: free.memory, total: 32 * GB }),
    disk: async () => ({ free: free.disk, total: 500 * GB }),
  },
});
const child = Bun.spawn(
  [
    process.execPath,
    "-e",
    `const inner = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "ignore", "ignore"] });
    console.log(inner.pid);
    setInterval(() => {}, 1000);`,
  ],
  { stdin: "ignore", stdout: "pipe", stderr: "ignore" },
);
const browser = await chromium.launch();
const errors: string[] = [];

/** An hour of use with a gap in it, as after the computer slept. */
function madeUp(now: number): ResourceSample[] {
  return Array.from({ length: 240 }, (_, i) => {
    const busy = i > 150 && i < 215;
    return {
      time: now - (239 - i) * 15000,
      memory: (0.45 + 0.05 * Math.sin(i / 9) + (busy ? 0.7 + (i - 150) / 90 : 0)) * GB,
      cpu: 1 + Math.abs(Math.sin(i / 3)) + (busy ? 22 + 9 * Math.sin(i / 2) : 0),
    };
  }).filter((_, i) => i < 80 || i > 100);
}
const settings = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const shot = (page: Page, name: string) =>
  page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
const warning = (page: Page, name = "Low on memory") => page.getByRole("button", { name, exact: true });
/** Loads the page again once the host saw what the computer has left now. */
async function reload(page: Page, low: string[]) {
  await page.waitForFunction(
    async (low) => {
      const answer = await fetch("/api/lowResources", {
        method: "POST",
        headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
        body: "[]",
      });
      return Object.keys(await answer.json()).join() === low;
    },
    low.join(),
    { polling: 100 },
  );
  const answered = page.waitForResponse("**/api/lowResources");
  await page.reload();
  await (await answered).finished();
}

try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 1000 },
    locale: "en-US",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  await page
    .locator(".threadbar")
    .getByRole("button", { name: "Improve project search", exact: true })
    .click();

  // The warning, and its way to the processes.
  await warning(page).click();
  const notice = page.getByRole("dialog", { name: "Low on memory" });
  await notice.getByText("410 MB left on this computer.").waitFor();
  await shot(page, "01-warning");
  await notice.getByRole("button", { name: "Show processes" }).click();
  const list = settings(page).getByRole("region", { name: "Process list" });
  const { value } = await child.stdout.getReader().read();
  const inner = Number(new TextDecoder().decode(value));
  await settings(page).getByRole("button", { name: "Refresh diagnostics" }).click();
  const stop = (pid: number) =>
    list.getByRole("button", { name: new RegExp("^Stop .* \\(" + pid + "\\)$") });
  await stop(inner).waitFor();
  // The app itself has no button.
  await list.getByRole("cell", { name: String(process.pid), exact: true }).waitFor();
  assert.equal(await stop(process.pid).count(), 0);
  await settings(page)
    .getByRole("img", { name: /^Memory: [\d.]+ [MG]B now, [\d.]+ [MG]B at most$/ })
    .waitFor();

  await stop(child.pid).click();
  const question = page.getByRole("alertdialog");
  await question.getByText("This ends process " + child.pid).waitFor();
  await shot(page, "02-stop");
  await question.getByRole("button", { name: "Cancel" }).click();
  assert.equal(child.exitCode, null);
  await stop(child.pid).click();
  await question.getByRole("button", { name: "Stop process" }).click();
  await child.exited;
  await stop(child.pid).waitFor({ state: "detached" });
  await stop(inner).waitFor({ state: "detached" });

  // The chart, with an hour of made-up use.
  const samples = madeUp(Date.now());
  await page.route("**/api/resourceHistory", (route) => route.fulfill({ json: samples }));
  await settings(page).getByRole("button", { name: "Refresh diagnostics" }).click();
  await settings(page).getByRole("combobox", { name: "Period" }).click();
  await page.getByRole("option", { name: "Last hour" }).click();
  const memory = settings(page).getByRole("img", { name: /^Memory: .*1\.\d GB at most$/ });
  await memory.waitFor();
  await memory.scrollIntoViewIfNeeded();
  const plot = (await memory.locator(".diag-plot").boundingBox())!;
  await page.mouse.move(plot.x + plot.width * 0.8, plot.y + 40);
  await memory.locator(".diag-tip").waitFor();
  await shot(page, "03-history");
  await page.setViewportSize({ width: 480, height: 1000 });
  await memory.scrollIntoViewIfNeeded();
  await shot(page, "04-narrow");
  await page.setViewportSize({ width: 1450, height: 1000 });
  await settings(page).getByRole("button", { name: "Appearance", exact: true }).click();
  await settings(page).getByRole("button", { name: "Light", exact: true }).first().click();
  await settings(page).getByRole("button", { name: "Maintenance", exact: true }).click();
  await settings(page).getByRole("button", { name: "View diagnostics", exact: true }).click();
  await memory.scrollIntoViewIfNeeded();
  await shot(page, "05-light");
  await page.keyboard.press("Escape");

  // Quiet until it clears: a reload keeps it, and the next time it runs low warns again.
  await warning(page).click();
  await shot(page, "06-warning-light");
  await notice.getByRole("button", { name: "Until it clears" }).click();
  await warning(page).waitFor({ state: "detached" });
  await reload(page, ["memory"]);
  assert.equal(await warning(page).count(), 0);
  free.memory = 8 * GB;
  await reload(page, []);
  free.memory = 0.3 * GB;
  await reload(page, ["memory"]);
  await warning(page).waitFor();
  // Hidden for an hour, memory stays quiet and the disk still warns.
  await warning(page).click();
  await notice.getByRole("button", { name: "For 1 hour" }).click();
  free.disk = 2 * GB;
  await reload(page, ["memory", "disk"]);
  await warning(page, "Almost out of disk space").click();
  await page.getByText("2.0 GB left").waitFor();
  assert.equal(await page.getByText("left on this computer").count(), 0);
  await shot(page, "07-disk");
  await page.getByRole("button", { name: "Show storage" }).click();
  await settings(page).getByRole("heading", { name: "Workspace storage" }).waitFor();
  assert.deepEqual(errors, []);
  console.log("Resources passed.");
} finally {
  await browser.close();
  child.kill();
  await host.close();
  await rm(project.profile, { recursive: true, force: true }).catch(() => {});
}
