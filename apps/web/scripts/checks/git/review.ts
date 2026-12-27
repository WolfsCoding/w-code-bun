import { chromium } from "playwright";
import { Database } from "bun:sqlite";
import { rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { repoPath } from "@w-code/testing/repo";
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
assert.equal(Bun.spawnSync(["git", "init", "-q"], { cwd: project.root }).exitCode, 0);
const file = join(project.root, "src/search.ts");
const before = await Bun.file(file).text();
const large = join(project.root, "src/second.ts");
const shared = join(project.root, "src/third.ts");
const scattered = join(project.root, "src/spread.ts");
const declarations = Array.from({ length: 300 }, (_, i) => `const value${i} = 1;\n`);
await Bun.write(scattered, declarations.join(""));
const created = join(project.root, "src/utility.ts");
const context = "// surrounding context\n".repeat(100);
function rewrite(name: string) {
  return (
    context +
    Array.from({ length: 30 }, (_, i) => `function ${name}${i}() {\n  return "${name}";\n}\n\n`).join(
      "",
    ) +
    context
  );
}
await Bun.write(shared, rewrite("oldValue"));
await Bun.write(large, context + "// before\n".repeat(60) + context);
let prompt = "";
const second = Promise.withResolvers<void>();
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true }));
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    run: async (input, emit) => {
      assert.equal(input.access, "full-access");
      prompt = input.prompt;
      if (prompt.includes("Second turn")) {
        await second.promise;
        emit({ type: "text", value: "Nothing to change." });
        return;
      }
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
        context + "// " + "x".repeat(140) + "\n" + "// after\n".repeat(59) + context,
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
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const capture = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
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
  const pane = page.getByRole("region", { name: "Turn history" });
  const preview = pane.getByRole("region", { name: "Changes preview" });
  const article = (path: string) => preview.getByRole("article", { name: path, exact: true });
  const inFile = (path: string, name: string) =>
    article(path).getByRole("button", { name, exact: true });
  const button = (name: string) => pane.getByRole("button", { name, exact: true });
  const confirm = page.getByRole("alertdialog");
  const accept = (name: string) => confirm.getByRole("button", { name, exact: true }).click();
  async function openHistory() {
    await page.keyboard.press("Control+Shift+p");
    await page.getByRole("combobox").fill("Turn history");
    await page.keyboard.press("Enter");
    await pane.waitFor();
  }
  const stats = (path: string) =>
    article(path).locator(".patch-added, .patch-removed").allTextContents();
  const input = page.getByLabel("Message agent");
  await input.fill("Increase the default limit and document normalization.");
  await title("Send message").click();
  await page.getByText("Updated the search defaults.", { exact: true }).waitFor();

  // Without an open file the conversation fills the window. The review makes room for itself.
  for (let tabs = await page.locator(".tab").count(); tabs; tabs--) {
    await page.locator(".tab").first().click({ button: "middle" });
    await page
      .locator(".tab")
      .nth(tabs - 1)
      .waitFor({ state: "detached" });
  }
  await page.locator(".full-chat").waitFor();
  await page.locator(".chat-log article").last().hover();
  await title("Review turn").last().click();
  await button("Expand all files").click();
  await article("src/search.ts").getByText("limit = 20").first().waitFor();
  assert.equal(await page.locator(".full-chat").count(), 0);
  assert.deepEqual(
    await preview.locator("article").evaluateAll((all) => all.map((a) => a.getAttribute("data-path"))),
    ["src/search.ts", "src/second.ts", "src/spread.ts", "src/third.ts", "src/utility.ts"],
  );
  assert.deepEqual(await stats("src/search.ts"), ["+3", "−2"]);
  await capture("turn");
  const activity = pane.locator("details");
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

  // The controls of the other diffs work here too.
  await button("Split diff view").click();
  await article("src/search.ts").locator(".patch-code.split").waitFor();
  await button("Stacked diff view").click();
  await article("src/search.ts").locator(".patch-code:not(.split)").waitFor();
  await button("File tree").click();
  assert.equal(await preview.locator('.diff-tree [data-item-path="src/utility.ts"]').count(), 1);
  await preview.locator('.diff-tree [data-item-path="src/third.ts"]').click();
  await article("src/third.ts").getByText("function newValue0()").waitFor();
  assert.deepEqual(await stats("src/third.ts"), ["+60", "−60"]);
  await preview.locator('.diff-tree [data-item-path="src/spread.ts"]').click();
  await article("src/spread.ts").getByText("value0 = 2").waitFor();
  assert.deepEqual(await stats("src/spread.ts"), ["+60", "−60"]);
  await capture("tree");
  await button("Collapse all files").click();
  assert.equal(await preview.locator('article [aria-expanded="true"]').count(), 0);
  await button("Expand all files").click();
  await button("File tree").click();
  assert.equal(await preview.getByRole("button", { name: /Stage/ }).count(), 0);

  // Lines between the changes can be shown.
  await article("src/search.ts").scrollIntoViewIfNeeded();
  const lines = article("src/search.ts").locator(".patch-row");
  const some = await lines.count();
  await inFile("src/search.ts", "Show all lines").click();
  await article("src/search.ts").locator(".patch-hunk").nth(1).waitFor({ state: "detached" });
  assert.ok((await lines.count()) > some);
  assert.deepEqual(await stats("src/search.ts"), ["+3", "−2"]);
  await inFile("src/search.ts", "Show changes only").click();

  // A comment on two lines goes to the agent, which runs while the turn stays open.
  const added = article("src/search.ts").locator('.patch-row:has([data-sign="+"])');
  await added.nth(0).locator("[data-number]:not([data-number=''])").first().click();
  await added
    .nth(1)
    .locator("[data-number]:not([data-number=''])")
    .first()
    .click({ modifiers: ["Shift"] });
  await preview.getByRole("textbox").fill("Explain this.");
  await capture("comment");
  await preview.getByRole("button", { name: /^Add/ }).click();
  await input.fill("Second turn");
  await title("Send message").click();
  await click("Restore all files");
  await pane.getByRole("alert").getByText("Wait for active turns to finish").waitFor();
  assert.equal(await confirm.count(), 0);
  second.resolve();
  await page.getByText("Nothing to change.", { exact: true }).waitFor();
  assert.match(prompt, /Diff: Turn “Increase the default limit and document normalization\.”/);
  assert.match(prompt, /```diff\n[^`]*\/\/ Normalized before matching/);
  assert.match(prompt, /Explain this\./);
  // The new turn joins the list. The reviewed one stays.
  const picker = pane.getByLabel("Select turn");
  await picker.click();
  await page.getByRole("option").nth(1).waitFor();
  await page.getByRole("option").filter({ hasText: "Second turn" }).click();
  await preview.getByText("No recorded file changes.").waitFor();
  await picker.click();
  await page.getByRole("option").filter({ hasText: "Increase the default" }).click();
  await button("Expand all files").click();
  await article("src/search.ts").getByText("limit = 20").first().waitFor();

  // An external revert predates Restore. It must not be adopted by Undo.
  await Bun.write(shared, rewrite("oldValue"));
  const existing = await Bun.file(shared).stat();
  await click("Restore all files");
  await confirm.getByText(/Remove src\/utility.ts/).waitFor();
  await confirm.getByText(/Already matches, skip src\/third.ts/).waitFor();
  await capture("restore-checkpoint");
  await accept("Restore all files");
  await pane.getByText("Restored 4 recorded files").waitFor();
  assert.equal(await Bun.file(created).exists(), false);
  assert.equal(await Bun.file(shared).text(), rewrite("oldValue"));
  assert.equal((await Bun.file(shared).stat()).ino, existing.ino);
  assert.equal((await Bun.file(shared).stat()).mtimeMs, existing.mtimeMs);
  assert.equal(await Bun.file(file).text(), before);
  await capture("restored-checkpoint");

  // The latest turn opens from Commands. An earlier one is a choice away.
  async function reopen() {
    await page.reload();
    await input.waitFor();
    await openHistory();
    await preview.getByText("No recorded file changes.").waitFor();
    await picker.click();
    await page.getByRole("option").filter({ hasText: "Increase the default" }).click();
    await article("src/search.ts").waitFor();
    await button("Expand all files").click();
  }
  await reopen();
  await article("src/third.ts").getByText("Already matches").waitFor();
  assert.equal(await button("Restore remaining files").count(), 0);
  await inFile("src/third.ts", "Check again").click();
  await pane.getByText("src/third.ts already matches its version before this turn.").waitFor();
  assert.equal(await confirm.count(), 0);
  await capture("independent-revert");
  await click("Undo all restores");
  await confirm.waitFor();
  assert.ok(!(await confirm.innerText()).includes("src/third.ts"));
  await capture("undo-owned-only");
  // Escape closes the question, and only then the diff.
  await page.keyboard.press("Escape");
  await confirm.waitFor({ state: "detached" });
  assert.equal(await pane.count(), 1);
  await click("Undo all restores");
  await accept("Undo all restores");
  await pane.getByText("Undid restore for 4 recorded files").waitFor();
  assert.equal(await Bun.file(created).text(), "export const active = true;\r\n");
  assert.equal(await Bun.file(shared).text(), rewrite("oldValue"));
  assert.equal((await Bun.file(shared).stat()).mtimeMs, existing.mtimeMs);

  // Simulate a crash after a write and an independent revert of a second
  // planned file. The two identical disk states require different Undo choices.
  await button("Close diff").click();
  await pane.waitFor({ state: "detached" });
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
  await reopen();
  await pane.getByText(/An interrupted restore needs review/).waitFor();
  assert.equal(await preview.getByText("Interrupted", { exact: true }).count(), 2);
  await capture("interrupted-restore");
  await click("Restore all files");
  await confirm.getByRole("heading", { name: "Restore 3 files and add 2 more to Undo?" }).waitFor();
  for (const path of ["src/third.ts", "src/utility.ts"])
    await confirm
      .getByText("Already matches, include in Undo " + path + " (Forget attempt to exclude)")
      .waitFor();
  await capture("pending-batch");
  await accept("Cancel");
  await inFile("src/third.ts", "Forget attempt").click();
  await confirm.getByRole("button", { name: "Cancel" }).and(page.locator(":focus")).waitFor();
  assert.equal(await confirm.locator("[data-variant=danger]").count(), 0);
  await capture("forget-attempt");
  await accept("Forget attempt");
  await pane.getByText(/Forgot the interrupted restore/).waitFor();
  await inFile("src/utility.ts", "Resume restore").click();
  await confirm
    .getByRole("heading", { name: "Add 1 file to Undo without changing disk contents?" })
    .waitFor();
  await confirm.getByText(/Already matches, include in Undo src\/utility.ts/).waitFor();
  await capture("resume-history");
  await accept("Update history");
  await pane.getByText("No files changed. 1 file added to Undo.", { exact: true }).waitFor();
  assert.equal(await Bun.file(created).exists(), false);
  await click("Undo all restores");
  assert.ok(!(await confirm.innerText()).includes("src/third.ts"));
  await accept("Undo all restores");
  await pane.getByText("Undid restore for 1 recorded file").waitFor();
  assert.equal(await Bun.file(created).text(), "export const active = true;\r\n");
  assert.equal((await Bun.file(shared).stat()).mtimeMs, existing.mtimeMs);
  await inFile("src/utility.ts", "Restore file").click();
  await accept("Restore file");
  await pane.getByText("Restored src/utility.ts").waitFor();
  assert.equal(await Bun.file(created).exists(), false);
  await inFile("src/utility.ts", "Undo restore").click();
  await accept("Undo restore");
  await pane.getByText("Undid restore for src/utility.ts").waitFor();
  assert.equal(await Bun.file(created).text(), "export const active = true;\r\n");
  await inFile("src/utility.ts", "Restore file").click();
  await accept("Restore file");
  await pane.getByText("Restored src/utility.ts").waitFor();
  await click("Restore remaining files");
  await confirm.getByText(/Restore 3 recorded files/).waitFor();
  assert.ok(!(await confirm.innerText()).includes("src/utility.ts"));
  await capture("restore-remaining");
  await accept("Restore remaining files");
  await pane.getByText("Restored 3 recorded files").waitFor();
  assert.equal(await Bun.file(created).exists(), false);
  assert.equal(await Bun.file(file).text(), before);
  await click("Undo all restores");
  await accept("Undo all restores");
  await pane.getByText("Undid restore for 4 recorded files").waitFor();
  assert.equal((await Bun.file(shared).stat()).mtimeMs, existing.mtimeMs);
  assert.notEqual(await Bun.file(file).text(), before);
  await inFile("src/search.ts", "Restore file").click();
  await accept("Restore file");
  await pane.getByText("Restored src/search.ts").waitFor();
  assert.equal(await Bun.file(file).text(), before);
  await page.evaluate(() => document.querySelector(".workbench")!.setAttribute("data-theme", "light"));
  await capture("light");
  await page.setViewportSize({ width: 560, height: 800 });
  await capture("narrow");
  // In a narrow window the conversation lies over the editor. The review comes to the front.
  await button("Close diff").click();
  if (await page.locator(".sidebar-host").isVisible()) await page.keyboard.press("Control+b");
  await page.locator(".sidebar-host").waitFor({ state: "hidden" });
  const reply = page.locator(".chat-log article").filter({ hasText: "Updated the search defaults." });
  await reply.hover();
  await reply.getByLabel("Review turn").click();
  await button("Expand all files").click();
  await article("src/search.ts").getByText("limit = 20").first().click();
  await capture("narrow-from-chat");
  await page.setViewportSize({ width: 1550, height: 824 });

  // Unsaved text blocks the restore of its file.
  await inFile("src/search.ts", "Open File").click();
  await pane.waitFor({ state: "detached" });
  const editor = page.locator(".we-input");
  await page.waitForFunction(
    (text) => (document.querySelector(".we-input") as HTMLTextAreaElement)?.value === text,
    before,
  );
  await editor.press("Control+Home");
  await page.keyboard.insertText("// Local edit\n");
  await reopenTurn();
  assert.equal(await inFile("src/search.ts", "Undo restore").isDisabled(), true);
  assert.equal(await inFile("src/second.ts", "Restore file").isDisabled(), false);
  await button("Close diff").click();
  await Bun.write(file, "// External edit\n" + before);
  await editor.press("Control+s");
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
  async function reopenTurn() {
    await openHistory();
    await picker.click();
    await page.getByRole("option").filter({ hasText: "Increase the default" }).click();
    await article("src/search.ts").waitFor();
  }
  await reopenTurn();
  await inFile("src/search.ts", "Undo restore").click();
  await pane.getByRole("alert").filter({ hasText: "Conflict" }).waitFor();
  assert.equal(await confirm.count(), 0);
  assert.equal(await Bun.file(file).text(), "// Local edit\n" + before);
  assert.deepEqual(errors, []);
  console.log(
    "Turn review in the diff pane, comments on it, external revert preserved by undo after reload, guarded overwrite and stale undo passed.",
  );
});
