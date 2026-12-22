import { chromium } from "playwright";
import { Database } from "bun:sqlite";
import { rm, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "./fixture";
import { choose, tip } from "./ui";
import { startHost } from "../packages/host";
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
assert.equal(Bun.spawnSync(["git", "init", "-q"], { cwd: project.root }).exitCode, 0);
const file = join(project.root, "src/search.ts");
const before = await Bun.file(file).text();
const large = join(project.root, "src/second.ts");
const shared = join(project.root, "src/third.ts");
const scattered = join(project.root, "src/spread.ts");
const declarations = Array.from({ length: 3000 }, (_, i) => `const value${i} = 1;\n`);
await Bun.write(scattered, declarations.join(""));
const created = join(project.root, "src/utility.ts");
const context = "// surrounding context\n".repeat(700);
function rewrite(name: string) {
  return (
    context +
    Array.from({ length: 150 }, (_, i) => `function ${name}${i}() {\n  return "${name}";\n}\n\n`).join(
      "",
    ) +
    context
  );
}
await Bun.write(shared, rewrite("oldValue"));
await Bun.write(large, context + "// before\n".repeat(600) + context);
const host = startHost({
  ...project,
  assets: resolve("dist"),
  run: async (input, emit) => {
    assert.equal(input.access, "full-access");
    emit({ type: "status", value: "reasoning" });
    emit({ type: "status", value: "reasoning" });
    await Bun.write(shared, rewrite("newValue"));
    await Bun.write(
      scattered,
      declarations.map((line, i) => (i % 5 === 0 ? line.replace(" = 1", " = 2") : line)).join(""),
    );
    await Bun.write(created, "export const active = true;\r\n");
    await Bun.write(
      large,
      context + "// " + "x".repeat(140) + "\n" + "// after\n".repeat(599) + context,
    );
    await Bun.write(
      file,
      before
        .replace("limit = 10", "limit = 20")
        .replace("query: string;", "// Normalized before matching\n  query: string; // User input"),
    );
    emit({
      type: "tool",
      value: {
        id: "edit",
        name: "Edit",
        status: "completed",
        changes: [{ kind: "update", path: "src/search.ts" }],
      },
    });
    emit({ type: "text", value: "Updated the search defaults." });
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const capture = async (name: string) => {
    if (shots) {
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(shots, name + ".png") });
    }
  };
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), providers: { codex: true, claude: true } },
    });
  });
  await page.goto(host.url);
  const title = (name: string) => tip(page, name);
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  // The editor takes focus when its file has loaded. Typing before that would land in the file.
  await page.locator(".we-input").first().waitFor();
  await page.getByLabel("Message agent").fill("Increase the default limit and document normalization.");
  await title("Send message").click();
  await page.getByText("Updated the search defaults.", { exact: true }).waitFor();
  await page.locator(".chat-log article").last().hover();
  await title("Review turn").last().click();
  await page.getByLabel("Changed file").waitFor();
  const activity = page.locator(".turn-review details");
  const summary = activity.locator("summary").filter({ hasText: /Thought \(×2\)$/ });
  await summary.click();
  assert.equal(
    await activity
      .locator("div:visible")
      .filter({ hasText: /Thought$/ })
      .count(),
    2,
  );
  await capture("activity");
  await summary.click();
  for (const panel of await page.locator(".review-comparison pre").all()) {
    const highlights = await panel.locator("mark").allTextContents();
    assert.equal(highlights.length, 2);
    assert.ok(!highlights.join("").includes("function searchProjects"));
  }
  const comparison = page.locator(".review-comparison pre");
  assert.equal(await comparison.count(), 2);
  const y = await comparison.evaluateAll((panels) =>
    panels.map((p) => p.querySelectorAll("mark")[1].getBoundingClientRect().top),
  );
  assert.equal(y[0], y[1]);
  const numbers = await comparison.evaluateAll((panels) =>
    panels.map((p) => p.querySelectorAll("mark")[1].previousElementSibling!.textContent),
  );
  assert.deepEqual(numbers, ["12", "13"]);
  await capture("history");
  const nav = page.locator(".review-navigation");
  await nav.getByLabel("Next change").click();
  await nav.getByText("1 of 2").waitFor();
  await nav.getByLabel("Previous change").click();
  await nav.getByText("2 of 2").waitFor();
  assert.equal(await comparison.locator("[aria-current=true]").count(), 2);
  await comparison
    .first()
    .getByRole("button", { name: /unchanged lines/ })
    .click();
  await comparison
    .first()
    .getByText(/function matches/)
    .waitFor();
  await comparison.first().evaluate((p) => (p.scrollTop = 90));
  await page.waitForFunction(() => {
    const panes = document.querySelectorAll(".review-comparison pre");
    return panes[0].scrollTop === 90 && panes[1].scrollTop === 90;
  });
  await capture("expanded");
  const filePicker = page.getByLabel("Changed file");
  await choose(filePicker, "src/second.ts");
  const folds = comparison.first().getByRole("button", { name: /unchanged lines/ });
  assert.equal(await folds.count(), 2);
  await folds.first().click();
  assert.equal(await folds.count(), 1);
  assert.equal(await comparison.last().locator(".review-expand").count(), 1);
  assert.equal(
    await comparison
      .last()
      .locator("mark")
      .evaluate((node) => node.getBoundingClientRect().height),
    12000,
  );
  await comparison.last().evaluate((p) => p.scrollTo(120, 13940));
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll(".review-comparison pre")).every(
      (p) => p.scrollTop === 13940 && p.scrollLeft === 120,
    ),
  );
  await capture("horizontal-sync");
  await comparison.first().evaluate((p) => (p.scrollLeft = 0));
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll(".review-comparison pre")).every((p) => p.scrollLeft === 0),
  );
  await capture("large-rewrite");
  await choose(filePicker, "src/third.ts");
  assert.equal(await folds.count(), 2);
  for (const pane of await comparison.all()) {
    assert.equal(await pane.locator("mark").count(), 150);
    assert.ok(!(await pane.locator("mark").allTextContents()).some((text) => text.includes("}")));
  }
  await nav.getByLabel("Next change").click();
  await nav.getByText("1 of 150").waitFor();
  await capture("repeated-context");
  await choose(filePicker, "src/spread.ts");
  assert.equal(await folds.count(), 0);
  await nav.getByLabel("Previous change").click();
  await nav.getByText("600 of 600").waitFor();
  for (const pane of await comparison.all()) {
    assert.equal(await pane.locator("mark").count(), 600);
    assert.equal(await pane.locator("[aria-current=true] .review-lines").textContent(), "2996");
    assert.ok(
      await pane.evaluate(
        (p) =>
          p.scrollHeight > p.clientHeight &&
          getComputedStyle(p, "::-webkit-scrollbar").width === "6px" &&
          getComputedStyle(p, "::-webkit-scrollbar-button").display === "none",
      ),
    );
  }
  await capture("scattered");
  // An external revert predates Restore. It must not be adopted by Undo.
  await Bun.write(shared, rewrite("oldValue"));
  const existing = await Bun.file(shared).stat();
  await choose(filePicker, "src/utility.ts");
  for (const pane of await comparison.all()) {
    assert.ok(
      await pane.evaluate(
        (p) =>
          getComputedStyle(p).overflow === "auto" &&
          p.scrollWidth === p.clientWidth &&
          p.scrollHeight === p.clientHeight,
      ),
    );
  }
  await capture("short-file");
  await click("Restore all files");
  const confirm = page.getByRole("alertdialog");
  await confirm.getByText(/Remove src\/utility.ts/).waitFor();
  await confirm.getByText(/Already matches, skip src\/third.ts/).waitFor();
  await capture("restore-checkpoint");
  await confirm.getByRole("button", { name: "Restore all files" }).click();
  await page.getByText("Restored 4 recorded files").waitFor();
  assert.equal(await Bun.file(created).exists(), false);
  assert.equal(await Bun.file(shared).text(), rewrite("oldValue"));
  assert.equal((await Bun.file(shared).stat()).ino, existing.ino);
  assert.equal((await Bun.file(shared).stat()).mtimeMs, existing.mtimeMs);
  assert.equal(await Bun.file(file).text(), before);
  await capture("restored-checkpoint");
  await title("Close history").click();
  await page.reload();
  await page.getByLabel("Message agent").waitFor();
  await page.keyboard.press("Control+Shift+p");
  await page.getByRole("combobox").fill("Turn history");
  await page.keyboard.press("Enter");
  await click("Restore remaining files");
  await page.getByText("All remaining files already match their versions before this turn.").waitFor();
  await choose(filePicker, "src/third.ts");
  const alreadyMatches = page.getByText("This file already matches its version before this turn.");
  await alreadyMatches.waitFor();
  await click("Check again");
  await alreadyMatches.waitFor();
  assert.equal(await page.getByRole("button", { name: "Restore remaining files" }).count(), 0);
  assert.equal(await confirm.count(), 0);
  await capture("independent-revert");
  await click("Undo all restores");
  await confirm.waitFor();
  assert.ok(!(await confirm.innerText()).includes("src/third.ts"));
  await capture("undo-owned-only");
  await confirm.getByRole("button", { name: "Undo all restores" }).click();
  await page.getByText("Undid restore for 4 recorded files").waitFor();
  assert.equal(await Bun.file(created).text(), "export const active = true;\r\n");
  assert.equal(await Bun.file(shared).text(), rewrite("oldValue"));
  assert.equal((await Bun.file(shared).stat()).mtimeMs, existing.mtimeMs);
  // Simulate a crash after a write and an independent revert of a second
  // planned file. The two identical disk states require different Undo choices.
  await title("Close history").click();
  const db = new Database(project.database);
  try {
    assert.equal(
      db.run(
        "INSERT INTO restoreIntents SELECT scope,thread,id,path FROM turnChanges WHERE path IN ('src/third.ts','src/utility.ts')",
      ).changes,
      2,
    );
  } finally {
    db.close();
  }
  await rm(created);
  await page.reload();
  await page.getByLabel("Message agent").waitFor();
  await page.keyboard.press("Control+Shift+p");
  await page.getByRole("combobox").fill("Turn history");
  await page.keyboard.press("Enter");
  await page.getByText(/An interrupted restore needs review/).waitFor();
  await filePicker.click();
  assert.equal(await page.getByRole("option").filter({ hasText: "interrupted restore" }).count(), 2);
  await page.keyboard.press("Escape");
  await choose(filePicker, "src/third.ts");
  await page.getByText(/Restore was interrupted/).waitFor();
  await capture("interrupted-restore");
  await click("Restore all files");
  await confirm.getByRole("heading", { name: "Restore 3 files and add 2 more to Undo?" }).waitFor();
  for (const path of ["src/third.ts", "src/utility.ts"])
    await confirm
      .getByText("Already matches, include in Undo " + path + " (Forget attempt to exclude)")
      .waitFor();
  await capture("pending-batch");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await click("Forget attempt");
  await confirm.getByRole("button", { name: "Cancel" }).and(page.locator(":focus")).waitFor();
  assert.equal(await confirm.locator(".wc-danger").count(), 0);
  await capture("forget-attempt");
  await confirm.getByRole("button", { name: "Forget attempt" }).click();
  await page.getByText(/Forgot the interrupted restore/).waitFor();
  await choose(filePicker, "src/utility.ts");
  await click("Resume restore");
  await confirm
    .getByRole("heading", { name: "Add 1 file to Undo without changing disk contents?" })
    .waitFor();
  await confirm.getByText(/Already matches, include in Undo src\/utility.ts/).waitFor();
  await capture("resume-history");
  await confirm.getByRole("button", { name: "Update history" }).click();
  await page.getByText("No files changed. 1 file added to Undo.", { exact: true }).waitFor();
  assert.equal(await Bun.file(created).exists(), false);
  await click("Undo all restores");
  assert.ok(!(await confirm.innerText()).includes("src/third.ts"));
  await confirm.getByRole("button", { name: "Undo all restores" }).click();
  await page.getByText("Undid restore for 1 recorded file").waitFor();
  assert.equal(await Bun.file(created).text(), "export const active = true;\r\n");
  assert.equal((await Bun.file(shared).stat()).mtimeMs, existing.mtimeMs);
  await choose(filePicker, "src/utility.ts");
  await click("Restore file");
  await confirm.getByRole("button", { name: "Restore file" }).click();
  await page.getByText("Restored src/utility.ts").waitFor();
  assert.equal(await Bun.file(created).exists(), false);
  await click("Undo restore");
  await confirm.getByRole("button", { name: "Undo restore" }).click();
  await page.getByText("Undid restore for src/utility.ts").waitFor();
  assert.equal(await Bun.file(created).text(), "export const active = true;\r\n");
  await click("Restore file");
  await confirm.getByRole("button", { name: "Restore file" }).click();
  await page.getByText("Restored src/utility.ts").waitFor();
  await click("Restore remaining files");
  await confirm.getByText(/Restore 3 recorded files/).waitFor();
  assert.ok(!(await confirm.innerText()).includes("src/utility.ts"));
  await capture("restore-remaining");
  await confirm.getByRole("button", { name: "Restore remaining files" }).click();
  await page.getByText("Restored 3 recorded files").waitFor();
  assert.equal(await Bun.file(created).exists(), false);
  assert.equal(await Bun.file(file).text(), before);
  await click("Undo all restores");
  await confirm.getByRole("button", { name: "Undo all restores" }).click();
  await page.getByText("Undid restore for 4 recorded files").waitFor();
  assert.equal((await Bun.file(shared).stat()).mtimeMs, existing.mtimeMs);
  await choose(filePicker, "src/search.ts");
  assert.notEqual(await Bun.file(file).text(), before);
  await click("Restore file");
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore file" }).click();
  await page.getByText("Restored src/search.ts").waitFor();
  assert.equal(await Bun.file(file).text(), before);
  await title("Close history").click();
  const input = page.locator(".we-input");
  await page.waitForFunction(
    (text) => (document.querySelector(".we-input") as HTMLTextAreaElement)?.value === text,
    before,
  );
  await input.press("Control+Home");
  await page.keyboard.insertText("// Local edit\n");
  await Bun.write(file, "// External edit\n" + before);
  await input.press("Control+s");
  await page.getByRole("dialog", { name: "Save conflict" }).waitFor();
  await capture("conflict");
  await click("Overwrite disk version");
  await Bun.write(file, "// Newer edit\n" + before);
  await click("Overwrite");
  await page.getByText(/file changed again/).waitFor();
  assert.equal(await Bun.file(file).text(), "// Newer edit\n" + before);
  await click("Overwrite disk version");
  await click("Overwrite");
  await page.locator(".tab .dot").waitFor({ state: "detached" });
  assert.equal(await Bun.file(file).text(), "// Local edit\n" + before);
  await page.keyboard.press("Control+Shift+p");
  await page.getByRole("combobox").fill("Turn history");
  await page.keyboard.press("Enter");
  await click("Undo restore");
  await page.getByRole("alert").filter({ hasText: "Conflict" }).waitFor();
  assert.equal(await page.getByRole("alertdialog").count(), 0);
  assert.equal(await Bun.file(file).text(), "// Local edit\n" + before);
  assert.deepEqual(errors, []);
  console.log(
    "Turn review, external revert preserved by undo after reload, guarded overwrite and stale undo passed.",
  );
} finally {
  await browser.close();
  host.close();
  await rm(project.profile, { recursive: true, force: true });
}
