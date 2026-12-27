import { chromium } from "playwright";
import { rm, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { draftOf, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Pass a screenshot directory to capture the disposable Orbit workspace.
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await fixture();
const write = (name: string, text = "") => Bun.write(join(project.root, name), text);
async function populate() {
  await Promise.all([
    write(
      "README.md",
      "# Orbit\n\nSearch projects by name or tag.\n\n## Development\n\nRun **bun test** to check the search index.\n",
    ),
    write("package.json", '{"name":"orbit","private":true}'),
    write("tsconfig.json", "{}"),
    write(".gitignore", "cache/\nnode_modules/\n"),
    write("bun.lock"),
    write("LICENSE"),
    write("src/components/ProjectList.tsx", "export const ProjectList = () => null;\n"),
    write("src/components/Tag.tsx"),
    write("src/components/Toolbar.tsx"),
    write("src/app.css", ".project-list {\n  display: grid;\n  gap: 12px;\n  padding: 16px;\n}\n"),
    write("src/main.tsx", "export const version = 1;\n"),
    write("src/search.test.ts"),
    write("public/orbit.svg"),
    write("public/index.html"),
    write("docs/guides/My notes.md", "# Notes"),
    write("tests/search.spec.ts"),
    write("node_modules/ignored.txt"),
  ]);
  git("add", ".");
  git("commit", "-qm", "Orbit fixture");
  await write("src/search.test.ts", "// Check case insensitive tag matching\n");
  await write("src/components/Filter.tsx", "export const Filter = () => null;\n");
}
function git(...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const result = Bun.spawnSync(
    [
      "git",
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgSign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.autocrlf=false",
      ...args,
    ],
    { cwd: project.root, env },
  );
  assert.equal(result.exitCode, 0, result.stderr.toString());
}
git("init", "-q", "-b", "main");
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true, maxRetries: 3 }));
  const host = startHost({ ...project, assets: repoPath("dist") });
  defer(() => host.close());
  // A new thread that keeps the editor tabs puts one split file in two threads.
  const seeded = await fetch(host.origin + "/api/preferences", {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(["device", { reuseTabs: true }]),
  });
  assert(seeded.ok);
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => {
    if (e.message !== "Canceled") errors.push(e.message);
  });
  page.setDefaultTimeout(4000);
  // Each visited thread keeps its own Explorer. Only the selected thread's one is shown.
  const tree = page.locator(".explorer:visible");
  const row = (path: string) => tree.locator('[data-item-path="' + path + '"]').first();
  const title = (name: string) => tip(page, name).filter({ visible: true });
  const menu = (name: string) => page.getByRole("menuitem", { name, exact: true });
  const search = tree.getByRole("searchbox");
  async function fromHeader(name: string | RegExp) {
    await tree.getByText("Files", { exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name, exact: true }).click();
  }
  async function filter(query: string) {
    await fromHeader(/^Filter files/);
    await search.fill(query);
  }
  const groups = page.getByRole("region", { name: "Editor group" });
  const left = groups.first();
  const right = groups.nth(1);
  const input = (path: string) =>
    page.getByRole("textbox", { name: "Code editor, " + path, exact: true });
  /** Waits for the notification of a failed action, which leaves no dialog open, and closes it. */
  async function failed(message: string | RegExp, shot?: string) {
    const notice = page.locator(".notice").filter({ has: page.getByText(message, { exact: true }) });
    await notice.waitFor();
    assert.equal(await page.locator("dialog[open]").count(), 0);
    if (shot) await capture(shot);
    await notice.getByRole("button", { name: "Dismiss" }).click();
  }
  async function capture(name: string) {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(shots, name + ".png") });
  }
  defer(async (failed) => {
    if (!failed) return;
    console.error(
      errors,
      await tree.innerText({ timeout: 500 }).catch(() => "No tree"),
      await page.locator("dialog").allTextContents(),
    );
    await capture("failure");
  });
  await page.goto(host.url);
  await page.locator(".we-source").getByText("searchProjects", { exact: true }).first().waitFor();
  await page.keyboard.press("Control+Shift+E");
  await tree.locator('[data-item-path="src/search.ts"][aria-selected="true"]').first().waitFor();
  assert.equal(await tree.locator(".explorer-toolbar button").count(), 0);
  assert.equal(await search.count(), 0);
  await fromHeader("Collapse all folders");
  await row("src/search.ts").waitFor({ state: "hidden" });
  await tree.locator('[data-folder-change="untracked"]').first().waitFor();
  await page.mouse.move(840, 500);
  await capture("matched");
  await fromHeader("Maximize Files");
  assert((await tree.boundingBox())!.width > 1000);
  await fromHeader("Restore Files");
  await populate();
  await fromHeader("Refresh");
  await row("README.md").waitFor();
  await title("src/search.ts").click();
  await tree.locator('[data-item-path="src/"][aria-expanded="true"]').first().waitFor();
  await row("src/components/").click();
  await row("src/components/Tag.tsx").waitFor();
  await title("src/search.ts").click();
  await tree.locator('[data-item-path="src/search.ts"][aria-selected="true"]').first().waitFor();
  await page.mouse.move(900, 480);
  await capture("tree");
  const dragged = await row("README.md").evaluate((node) => {
    const dataTransfer = new DataTransfer();
    const options = { bubbles: true, composed: true, cancelable: true, dataTransfer };
    node.dispatchEvent(new DragEvent("dragstart", options));
    const mention = dataTransfer.getData("application/x-t3code-composer-mention");
    node.dispatchEvent(new DragEvent("dragend", options));
    return mention;
  });
  assert.equal(dragged, "[README.md](README.md)");
  assert.equal(await page.locator(".tab").count(), 2);
  await row("README.md").click({ button: "right" });
  await menu("Open preview").waitFor();
  await capture("context");
  await menu("Open preview").click();
  await page.getByRole("heading", { name: "Orbit" }).waitFor();
  await capture("markdown");
  await page.keyboard.press("Escape");
  await row("README.md").click({ button: "right" });
  const downloaded = page.waitForEvent("download");
  await menu("Download").click();
  assert.equal((await downloaded).suggestedFilename(), "README.md");
  await row("src/").focus();
  await page.keyboard.press("ArrowLeft");
  await row("src/search.ts").waitFor({ state: "hidden" });
  await page.keyboard.press("ArrowRight");
  await row("src/search.ts").waitFor();
  await page.keyboard.press("ArrowDown");
  assert.equal(
    await tree.locator("button[data-item-path]:focus").getAttribute("data-item-path"),
    "src/components/",
  );
  await page.keyboard.press("Shift+F10");
  assert(await menu("New file").evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+f");
  assert(await search.evaluate((node) => document.activeElement === node));
  await search.fill("missing.item");
  await tree.getByText("No matching files.").waitFor();
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "detached" });
  await row("src/main.tsx").click();
  await page.locator(".tab[data-preview]").getByText("main.tsx").waitFor();
  await row("README.md").click();
  await page.locator(".tab[data-preview]").getByText("README.md").waitFor();
  await capture("preview");
  assert.equal(await page.locator(".tab").count(), 3);
  await row("README.md").dblclick();
  await page.locator(".tab[data-preview]").waitFor({ state: "detached" });
  await filter("My notes");
  await row("docs/guides/My notes.md").waitFor();
  await capture("search");
  await row("docs/guides/My notes.md").click();
  assert.equal(await search.inputValue(), "My notes");
  await title("Close file filter").click();
  await tree
    .locator('[data-item-path="docs/guides/My notes.md"][aria-selected="true"]')
    .first()
    .waitFor();
  await filter("My notes");
  await row("docs/guides/My notes.md").waitFor();
  await title("src/search.ts").click();
  await row("src/search.ts").waitFor();
  await search.waitFor({ state: "detached" });
  await fromHeader("Expand all folders");
  await row("public/index.html").waitFor();
  await row("docs/guides/My notes.md").waitFor();
  assert.equal(await row("node_modules/ignored.txt").count(), 0);
  await fromHeader("Collapse all folders");
  await row("src/search.ts").waitFor({ state: "hidden" });
  await title("src/search.ts").click();
  await row("src/search.ts").waitFor();
  await write(".config/orbit.json", "{}");
  await fromHeader("Refresh");
  await row(".config/").waitFor();
  await page.keyboard.press("Control+Alt+h");
  await row(".gitignore").waitFor({ state: "hidden" });
  assert.equal(await row(".config/").count(), 0);
  await filter("orbit");
  await row("public/orbit.svg").waitFor();
  assert.equal(await row(".config/orbit.json").count(), 0);
  await page.keyboard.press("Control+Alt+h");
  await row(".config/orbit.json").waitFor();
  await page.keyboard.press("Control+Alt+h");
  await row(".config/orbit.json").waitFor({ state: "hidden" });
  await title("Close file filter").click();
  await page.reload();
  await page.locator(".we-source").getByText("searchProjects", { exact: true }).first().waitFor();
  await page.keyboard.press("Control+Shift+E");
  await row("README.md").waitFor();
  assert.equal(await row(".gitignore").count(), 0);
  await row("README.md").click({ button: "right" });
  await capture("hidden-menu");
  const checkbox = (name: RegExp, checked: boolean) =>
    page.getByRole("menuitemcheckbox", { name, checked });
  await checkbox(/Show git-ignored files/, true).waitFor();
  await checkbox(/Show hidden files/, false).click();
  await row(".gitignore").waitFor();
  await tree.locator(".explorer-body").click({ button: "right", position: { x: 100, y: 550 } });
  await checkbox(/Show hidden files/, true).waitFor();
  await capture("hidden-background-menu");
  await page.keyboard.press("Escape");
  // Ignored entries and those hidden by hand stay in their place, greyed out.
  const dim = (path: string) => row(path).and(tree.locator('[data-item-git-status="ignored"]'));
  await write("docs/cache/index.bin");
  await fromHeader("Refresh");
  await dim("node_modules/").click();
  await row("node_modules/ignored.txt").click();
  await page.locator(".tab[data-preview]").getByText("ignored.txt").waitFor();
  assert.equal(await row("src/search.ts").and(tree.locator('[aria-selected="true"]')).count(), 0);
  await row("docs/").click();
  await dim("docs/cache/").waitFor();
  await capture("ignored");
  await row("README.md").click({ button: "right" });
  await checkbox(/Show git-ignored files/, true).click();
  await row("node_modules/").waitFor({ state: "detached" });
  await row("docs/cache/").waitFor({ state: "detached" });
  await row(".gitignore").waitFor();
  await row("tests/").click({ button: "right" });
  await capture("hide-menu");
  await menu("Hide").click();
  await dim("tests/").click();
  await row("tests/search.spec.ts").click({ button: "right" });
  await menu("New file").waitFor();
  assert.equal(await menu("Hide").count(), 0);
  await page.keyboard.press("Escape");
  await row("LICENSE").click({ button: "right" });
  await menu("Hide").click();
  await dim("LICENSE").waitFor();
  await capture("hidden-by-hand");
  await filter("search.spec");
  await row("tests/search.spec.ts").waitFor();
  await page.keyboard.press("Control+Alt+h");
  await tree.getByText("No matching files.").waitFor();
  await title("Close file filter").click();
  await row("README.md").waitFor();
  await row("tests/").waitFor({ state: "detached" });
  await page.reload();
  await page.locator(".we-source").first().waitFor();
  await page.keyboard.press("Control+Shift+E");
  await row("README.md").waitFor();
  for (const path of ["LICENSE", "node_modules/", ".gitignore"])
    assert.equal(await row(path).count(), 0);
  await row("README.md").click({ button: "right" });
  await checkbox(/Show git-ignored files/, false).click();
  await dim("node_modules/").waitFor();
  assert.equal(await row("LICENSE").count(), 0);
  await page.keyboard.press("Control+Alt+h");
  for (const path of ["tests/", "LICENSE"]) {
    await dim(path).click({ button: "right" });
    await menu("Unhide").click();
    await dim(path).waitFor({ state: "detached" });
    await row(path).waitFor();
  }
  await capture("unhidden");
  // Take the preview tab back from the ignored file.
  await filter("My notes");
  await row("docs/guides/My notes.md").click();
  await title("src/search.ts").click();
  await row("src/search.ts").and(tree.locator('[aria-selected="true"]')).waitFor();
  await row("src/").click({ button: "right" });
  await menu("New folder").click();
  const field = page.getByLabel("Workspace path");
  assert.equal(await field.inputValue(), "src/");
  await field.fill("src/utils");
  await field.press("Enter");
  await row("src/utils/").click({ button: "right" });
  await menu("New file").click();
  await field.fill("src/utils/token.ts");
  await field.press("Enter");
  await row("src/utils/token.ts").waitFor();
  await input("src/utils/token.ts").waitFor();
  const source = "export function tokenize(query: string) {\n  return query.trim().split(/\\s+/);\n}\n";
  await input("src/utils/token.ts").fill(source);
  await page.keyboard.press("Control+s");
  await page.locator(".tab.active .dot").waitFor({ state: "detached" });
  // A new file takes the platform's line ending.
  assert.equal(
    await Bun.file(join(project.root, "src/utils/token.ts")).text(),
    process.platform === "win32" ? source.replaceAll("\n", "\r\n") : source,
  );
  await title("Split Editor Right").click();
  await input("src/utils/token.ts").nth(1).waitFor();
  await page.keyboard.press("Control+n");
  // The files of a thread are out of reach until something is typed into it.
  await page.getByLabel("Message agent").fill("Look around");
  await title("Explorer").click();
  await row("src/utils/token.ts").waitFor();
  await input("src/utils/token.ts").nth(1).waitFor();
  await tip(left, "src/utils/token.ts").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin tab", exact: true }).click();
  await tip(right, "src/utils/token.ts").click();
  await row("src/main.tsx").click();
  await tip(right.locator(".tab[data-preview]"), "src/main.tsx").waitFor();
  await row("src/app.css").click();
  await tip(right.locator(".tab[data-preview]"), "src/app.css").waitFor();
  assert.equal(await right.locator(".tab").count(), 2);
  assert.equal(await title("src/main.tsx").count(), 0);
  await tip(left.locator('.tab.active[data-pinned="true"]'), "src/utils/token.ts").waitFor();
  await capture("split-preview");
  await tip(right, "src/utils/token.ts").click();
  await row("src/utils/token.ts").focus();
  await page.keyboard.press("F2");
  await field.fill("src/utils/tokenize.ts");
  await capture("rename");
  await field.press("Enter");
  await input("src/utils/tokenize.ts").nth(1).waitFor();
  assert.deepEqual(
    await input("src/utils/tokenize.ts").evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLTextAreaElement).value),
    ),
    [source, source],
  );
  await tip(left.locator('.tab.active[data-pinned="true"]'), "src/utils/tokenize.ts").waitFor();
  await tip(right.locator(".tab.active"), "src/utils/tokenize.ts").waitFor();
  assert.equal(await title("src/utils/token.ts").count(), 0);
  await capture("split-renamed");
  await page.getByRole("button", { name: "Improve project search", exact: true }).click();
  await input("src/utils/tokenize.ts").nth(1).waitFor();
  assert.equal(await title("src/utils/tokenize.ts").count(), 2);
  // The thread comes back with the panel it had: its own Explorer, which followed the rename.
  await row("src/utils/tokenize.ts").focus();
  await page.keyboard.press("Delete");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await row("src/utils/tokenize.ts").waitFor({ state: "hidden" });
  await right.waitFor({ state: "detached" });
  assert.equal(await title("src/utils/tokenize.ts").count(), 0);
  assert.equal(await Bun.file(join(project.root, "src/utils/tokenize.ts")).exists(), false);
  // The next tab reveals its file, which moves the rows below it.
  await row("docs/guides/My notes.md").waitFor();
  await row("public/").click({ button: "right" });
  await page.getByRole("menuitem", { name: /Delete/ }).click();
  await page.getByText(/public and everything in it, including hidden files\./).waitFor();
  await capture("delete-folder");
  if (process.platform === "win32") {
    // Windows keeps a folder that a program works in.
    const holder = Bun.spawn(
      [process.execPath, "-e", "console.log('ready'); setInterval(() => {}, 1000)"],
      { cwd: join(project.root, "public"), stdout: "pipe" },
    );
    try {
      await holder.stdout.getReader().read();
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      await failed(
        "Could not completely delete public. It is in use by a terminal or another program. Close that and try again.",
        "delete-failed",
      );
    } finally {
      holder.kill();
      await holder.exited;
    }
    await row("public/").click({ button: "right" });
    await page.getByRole("menuitem", { name: /Delete/ }).click();
  }
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await row("public/").waitFor({ state: "hidden" });
  assert.equal(await Bun.file(join(project.root, "public/index.html")).exists(), false);
  await write("src/new.ts");
  await fromHeader("Refresh");
  await row("src/new.ts").waitFor();
  await rename(join(project.root, "src/new.ts"), join(project.root, "src/moved.ts"));
  await fromHeader("Refresh");
  await row("src/moved.ts").waitFor();
  assert.equal(await row("src/new.ts").count(), 0);
  await row("src/moved.ts").click();
  await input("src/moved.ts").click();
  await page.keyboard.type("unsaved");
  await row("src/").click({ button: "right" });
  await page.getByRole("menuitem", { name: /Rename/ }).click();
  await field.fill("lib");
  await field.press("Enter");
  await failed(/^Save or discard unsaved changes in src\/moved\.ts first\.$/);
  for (const [action, path, message] of [
    ["New file", "README.md", "Could not create README.md. It already exists."],
    ["New folder", "docs", "Could not create docs. It already exists."],
    ["New folder", "none/x", "Could not create none/x. The folder to put it in does not exist."],
  ]) {
    await row("README.md").click({ button: "right" });
    await menu(action).click();
    await field.fill(path);
    await field.press("Enter");
    await failed(message);
  }
  await row("README.md").click({ button: "right" });
  await page.getByRole("menuitem", { name: /Rename/ }).click();
  await field.fill("LICENSE");
  await field.press("Enter");
  await failed("Could not rename README.md. LICENSE already exists.", "rename-failed");
  await row("README.md").click({ button: "right" });
  await menu("Add to chat").click();
  await page.getByLabel("Message agent").waitFor();
  assert.match(await draftOf(page.getByLabel("Message agent")), /\[README.md\]\(README.md\)/);
  assert.deepEqual(errors, []);
  console.log("Explorer integration passed");
});
