import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "../packages/host";
import { fixture } from "./fixture";

// Run after build:web. The optional argument receives screenshots of the disposable checkout.
const project = await fixture();
const { root, profile } = project;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
function git(...args: string[]) {
  const process = Bun.spawnSync(["git", ...args], { cwd: root, env });
  if (process.exitCode) throw Error(process.stderr.toString());
  return process.stdout.toString();
}
const file = "src/search.ts";
const disk = Bun.file(join(root, file));
const index = () => git("show", ":" + file);
const original = await disk.text();
const first = original.replace("limit = 10", "limit = 20");
const last = original.replace("tag.toLowerCase()", "tag.trim().toLowerCase()");
const both = first.replace("tag.toLowerCase()", "tag.trim().toLowerCase()");
git("init", "-b", "main");
for (const [key, value] of Object.entries({
  "user.name": "Example",
  "user.email": "example@example.invalid",
  "commit.gpgSign": "false",
  "core.hooksPath": "/dev/null",
  "core.autocrlf": "false",
}))
  git("config", key, value);
git("add", ".");
git("commit", "-m", "Initial search");
await Bun.write(disk, both);
await Bun.write(join(root, "README.md"), "# Orbit\n");
const host = startHost({ ...project, assets: resolve("dist") });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const requests: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/gitAction")) requests.push(request.postDataJSON()[0]);
  });
  const capture = async (name: string) => {
    if (!process.argv[2]) return;
    await mkdir(process.argv[2], { recursive: true });
    await page.mouse.move(925, 50);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(process.argv[2], name + ".png") });
  };
  const preview = page.getByRole("region", { name: "Changes preview" });
  const choose = (group: string, path = file) =>
    page
      .locator("section")
      .and(page.getByLabel(group, { exact: true }))
      .getByRole("button", { name: "Show Changes " + path, exact: true })
      .click();
  const stage = preview.getByRole("button", { name: "Stage Hunk", exact: true });
  const unstage = preview.getByRole("button", { name: "Unstage Hunk", exact: true });
  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  await page.getByTitle("Source Control", { exact: true }).click();
  await choose("Changes", "README.md");
  await preview.getByText("# Orbit", { exact: true }).waitFor();
  assert.equal(await stage.count(), 0);
  assert.equal(await preview.getByRole("checkbox").count(), 0);
  await choose("Changes");
  await stage.nth(1).waitFor();
  await capture("stage-hunks");
  await stage.nth(1).click();
  await page.locator('section[aria-label="Staged Changes"]').waitFor();
  await preview.getByText("limit = 20", { exact: false }).waitFor();
  assert.equal(await stage.count(), 1);
  assert.equal(index(), last);
  assert.equal(await disk.text(), both);
  await capture("partial-index");
  await stage.click();
  await preview.getByText("No remaining changes", { exact: false }).waitFor();
  assert.equal(index(), both);
  await choose("Staged Changes");
  await preview.getByTitle("Split diff view").click();
  await unstage.nth(1).waitFor();
  await capture("unstage-hunks");
  await unstage.first().click();
  await page
    .locator('section[aria-label="Changes"]')
    .getByRole("button", { name: "Show Changes " + file, exact: true })
    .waitFor();
  await preview.getByText("tag.trim()", { exact: false }).waitFor();
  assert.equal(await unstage.count(), 1);
  assert.equal(index(), last);
  assert.equal(await disk.text(), both);
  await unstage.click();
  await preview.getByText("No remaining changes", { exact: false }).waitFor();
  assert.equal(index(), original);
  assert.equal(await disk.text(), both);
  await choose("Changes");
  await stage.nth(1).waitFor();
  await Bun.write(disk, both + "// external edit\n");
  await stage.first().click();
  await page.getByText("Git status changed.", { exact: false }).click();
  await preview.getByText("// external edit", { exact: false }).waitFor();
  assert.equal(index(), original);
  assert.equal(await disk.text(), both + "// external edit\n");
  assert.equal(requests.length, 5);
  for (const request of requests) {
    assert.deepEqual(Object.keys(request).sort(), ["hunk", "hunkId", "kind", "path", "revision"]);
    assert.equal(request.path, file);
  }
  // Two adjacent replacements share one hunk. Select their old and new sides
  // independently; unified ordinals stay the same when switching layouts.
  const adjacent = first.replace("query.trim().toLowerCase()", "query.trim().toLocaleLowerCase()");
  const line = (side: "added" | "removed", n: number) =>
    preview.getByRole("checkbox", { name: "Select " + side + " line " + n, exact: true });
  const stageLines = preview.getByRole("button", { name: "Stage Selected Lines", exact: true });
  const unstageLines = preview.getByRole("button", { name: "Unstage Selected Lines", exact: true });
  await Bun.write(disk, adjacent);
  await page.locator(".changes").getByTitle("Refresh", { exact: true }).click();
  await preview.getByText("toLocaleLowerCase()", { exact: false }).waitFor();
  assert.equal(await stage.count(), 1);
  await preview.getByTitle("Stacked diff view").click();
  await line("removed", 12).click();
  await line("added", 13).click({ modifiers: ["Shift"] });
  assert.equal(await preview.getByRole("checkbox", { checked: true }).count(), 4);
  await preview.getByTitle("Clear selection").click();
  assert.equal(await preview.getByRole("checkbox", { checked: true }).count(), 0);
  await line("removed", 12).check();
  await line("added", 12).check();
  assert(await stage.isDisabled());
  await capture("stage-lines");
  await stageLines.click();
  await page.locator('section[aria-label="Staged Changes"]').waitFor();
  await line("added", 13).waitFor();
  assert.equal(await preview.getByRole("checkbox").count(), 2);
  assert.equal(index(), first);
  assert.equal(await disk.text(), adjacent);
  await capture("partial-lines");
  await line("removed", 13).check();
  await line("added", 13).click({ modifiers: ["Shift"] });
  await stageLines.click();
  await preview.getByText("No remaining changes", { exact: false }).waitFor();
  assert.equal(index(), adjacent);
  await choose("Staged Changes");
  await line("removed", 13).check();
  await preview.getByTitle("Split diff view").click();
  assert(await line("removed", 13).isChecked());
  await line("added", 13).click({ modifiers: ["Shift"] });
  assert.equal(await preview.getByRole("checkbox", { checked: true }).count(), 2);
  await capture("unstage-lines");
  await unstageLines.click();
  await page
    .locator('section[aria-label="Changes"]')
    .getByRole("button", { name: "Show Changes " + file, exact: true })
    .waitFor();
  await line("added", 12).waitFor();
  assert.equal(index(), first);
  assert.equal(await disk.text(), adjacent);
  await choose("Changes");
  await line("added", 13).check();
  await Bun.write(disk, adjacent + "// another external edit\n");
  await stageLines.click();
  await page.getByText("Git status changed.", { exact: false }).click();
  await preview.getByText("// another external edit", { exact: false }).waitFor();
  assert.equal(index(), first);
  assert.equal(await disk.text(), adjacent + "// another external edit\n");
  assert.deepEqual(
    requests.slice(5).map((r) => [r.kind, r.lines]),
    [
      ["stageLines", [0, 2]],
      ["stageLines", [0, 1]],
      ["unstageLines", [1, 3]],
      ["stageLines", [1]],
    ],
  );
  for (const request of requests.slice(5))
    assert.deepEqual(Object.keys(request).sort(), [
      "hunk",
      "hunkId",
      "kind",
      "lines",
      "path",
      "revision",
    ]);
  await preview.getByTitle("Close diff").click();
  await page.locator(".we-input").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("// unsaved");
  await page.locator(".dot").waitFor();
  await choose("Changes");
  await stage.first().waitFor();
  assert(await stage.first().isDisabled());
  assert(await line("added", 13).isDisabled());
  await choose("Staged Changes");
  await line("removed", 12).waitFor();
  assert(await line("removed", 12).isDisabled());
  assert.equal(index(), first);
  assert.equal(await disk.text(), adjacent + "// another external edit\n");
  assert.deepEqual(errors, []);
  console.log(
    "Hunk and line UI passed: two independent hunks, adjacent replacements, stacked and split, partial index, reverse apply, stale and dirty guards, no patch payload.",
  );
} finally {
  await browser.close();
  host.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
}
