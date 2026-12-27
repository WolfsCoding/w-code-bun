// Run after build:web. Links to files in a reply: opening them in a dialog or the editor, their menu
// with the diff, reveal, download, copies and paths, and files outside the project, which open
// read-only. Network paths, scripts and files behind links stay closed. No provider is contacted.
// Screenshots go to the folder given, or artifacts/links.
import { chromium, type Page } from "playwright";
import { cp, mkdir, realpath, rm, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost, type HostOptions } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";
import { tip } from "@w-code/testing/ui";

const shots = resolve(process.argv[2] ?? "artifacts/links");
await mkdir(shots, { recursive: true });
const project = await fixture();
const root = await realpath(project.root);
const notes = join(await realpath(project.profile), "notes");
await mkdir(notes);
assert.equal(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode, 0);
const plan = Array.from({ length: 400 }, (_, i) => `export const step${i + 1} = ${i + 1};\r\n`);
await Bun.write(join(notes, "plan.ts"), plan.join(""));
await cp(repoPath("docs/images/w-code.png"), join(notes, "shot.png"));
await Bun.write(join(notes, "data.bin"), new Uint8Array([1, 0, 2]));
await Bun.write(join(notes, "large.txt"), "x".repeat(1024 * 1024 + 1));
await symlink(notes, join(root, "linked"), "junction");

const reply = `I changed [the project type](src/project.ts:1) and read [search](src/search.ts#L12). Try \`src/project.ts --dry-run\`.

- Outside: [the plan](<${join(notes, "plan.ts")}:200>), [the shot](../notes/shot.png)
- Not text: [data](../notes/data.bin), [large](../notes/large.txt), [gone](../notes/gone.md)
- Closed: [linked](linked/plan.ts), [share](//127.0.0.1/share/a.md), [server](file://127.0.0.1/share/a.md), [script](javascript:window.hacked=1)
`;
const revealed: string[] = [];
const copiedFiles: string[] = [];
const run: HostOptions["run"] = async (_, emit) => {
  await Bun.write(join(root, "src/extra.ts"), "export const extra = true;\n");
  await Bun.write(join(root, "src/project.ts"), "export interface Project { name: string }\n");
  const changes = [
    { kind: "add" as const, path: "src/extra.ts" },
    { kind: "update" as const, path: join(root, "src/project.ts") },
  ];
  emit({ type: "tool", value: { id: "edit", name: "Edit", status: "completed", changes } });
  emit({ type: "text", value: reply });
};
const start = (options: Partial<HostOptions> = {}) =>
  startHost({ database: project.database, assets: repoPath("dist"), run, ...options });

const browser = await chromium.launch();
const errors: string[] = [];
let host = start({
  chooseFolder: async () => undefined,
  revealEntry: (path) => void revealed.push(path),
  copyFile: (path) => void copiedFiles.push(path),
});
try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 900 },
    locale: "en-US",
    reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  async function visit() {
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/init", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: { ...(await response.json()), providers: { codex: true, claude: true } },
      });
    });
    await page.goto(host.url);
    return page;
  }
  const linkIn = (page: Page, name: string) =>
    page.locator(".agent-chat .answer").last().getByRole("button", { name, exact: true });
  const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
  const itemsOf = async (page: Page, name: string) => {
    await linkIn(page, name).click({ button: "right" });
    return page.getByRole("menu", { name: "File actions" }).getByRole("menuitem").allInnerTexts();
  };

  const page = await visit();
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const input = page.getByLabel("Message agent");
  await input.fill("Shorten the type");
  await input.press("Enter");
  await linkIn(page, "the plan").waitFor();
  await page.getByRole("button", { name: "Stop agent" }).waitFor({ state: "detached" });

  // A double-click takes a whole piece of code, also with dots and dashes in it.
  await page.locator(".answer code").last().dblclick();
  assert.equal(await page.evaluate(() => String(getSelection())), "src/project.ts --dry-run");

  const viewer = page.locator(".chat-viewer");
  await linkIn(page, "search").click();
  await viewer.locator("code", { hasText: "searchProjects" }).waitFor();
  await shot("dialog");
  await page.setViewportSize({ width: 420, height: 800 });
  await shot("dialog-narrow");
  await page.setViewportSize({ width: 1450, height: 900 });
  await viewer.getByRole("button", { name: "Open in editor" }).click();
  await viewer.waitFor({ state: "detached" });
  await page.locator(".status-bar").getByText("12:1").waitFor();
  assert.deepEqual(await itemsOf(page, "the project type"), [
    "Open",
    "Open diff",
    "Reveal in File Explorer",
    "Copy file",
    "Copy path",
    "Copy relative path",
  ]);
  await shot("menu");
  await item(page, "Open diff").click();
  const review = page.getByRole("article", { name: "src/project.ts", exact: true });
  // The turn changed another file first. Files can start collapsed.
  const collapsed = review.locator("button.fill[aria-expanded=false]");
  await review.waitFor();
  if (await collapsed.count()) await collapsed.click();
  await review.getByText("interface Project").first().waitFor();
  await shot("diff");
  await page.getByRole("button", { name: "Close diff" }).click();
  await review.waitFor({ state: "detached" });

  const copied = () => page.evaluate(() => navigator.clipboard.readText());
  for (const [name, label, text] of [
    ["the project type", "Copy path", join(root, "src/project.ts")],
    ["the project type", "Copy relative path", "src/project.ts"],
    ["the plan", "Copy path", join(notes, "plan.ts")],
    ["the shot", "Copy path", join(notes, "shot.png")],
  ]) {
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await itemsOf(page, name);
    await item(page, label).click();
    await page.waitForFunction(() => navigator.clipboard.readText());
    assert.equal(await copied(), text);
  }
  assert.ok(!(await itemsOf(page, "search")).includes("Open diff"));
  await page.keyboard.press("Escape");
  // From the keyboard too.
  await linkIn(page, "the plan").focus();
  await page.keyboard.press("Shift+F10");
  await item(page, "Reveal in File Explorer").click();
  await itemsOf(page, "search");
  await item(page, "Reveal in File Explorer").click();
  await page.waitForFunction(() => !document.querySelector('[role="menu"]'));
  for (const end = Date.now() + 5000; revealed.length < 2 && Date.now() < end;)
    await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.deepEqual(revealed, [join(notes, "plan.ts"), join(root, "src/search.ts")]);
  await itemsOf(page, "the plan");
  await item(page, "Copy file").click();
  await tip(page, "Explorer").click();
  await page.locator('.explorer:visible [data-item-path="src/project.ts"]').click({ button: "right" });
  await shot("explorer-menu");
  await item(page, "Copy file").click();
  await page.waitForFunction(() => !document.querySelector('[role="menu"]'));
  for (const end = Date.now() + 5000; copiedFiles.length < 2 && Date.now() < end;)
    await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.deepEqual(copiedFiles, [join(notes, "plan.ts"), join(root, "src/project.ts")]);
  await tip(page, "Conversation").click();

  await linkIn(page, "the plan").click();
  await viewer.locator("code", { hasText: "step400" }).waitFor();
  assert.ok(await viewer.getByText("Read-only").isVisible());
  await shot("outside");
  // The line it names is marked and in view, on the row of its text.
  const line = await viewer.evaluate((viewer) => {
    const mark = viewer.querySelector(".chat-file-line")!.getBoundingClientRect();
    const box = viewer.querySelector(".chat-file-text")!.getBoundingClientRect();
    const range = document.createRange();
    const walker = document.createTreeWalker(viewer.querySelector("code")!, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) if (walker.currentNode.textContent === "step200") break;
    range.selectNodeContents(walker.currentNode);
    const text = range.getBoundingClientRect();
    return {
      inView: mark.top > box.top && mark.bottom < box.bottom,
      onText: text.top >= mark.top - 1 && text.bottom <= mark.bottom + 1,
    };
  });
  assert.deepEqual(line, { inView: true, onText: true });
  await page.evaluate(() => {
    document.querySelector<HTMLElement>(".workbench")!.dataset.theme = "light";
  });
  await shot("outside-light");
  await page.evaluate(() => {
    document.querySelector<HTMLElement>(".workbench")!.dataset.theme = "midnight";
  });
  await page.setViewportSize({ width: 420, height: 800 });
  await shot("outside-narrow");
  await page.setViewportSize({ width: 1450, height: 900 });
  await page.keyboard.press("Escape");
  await viewer.waitFor({ state: "detached" });
  await linkIn(page, "the shot").click();
  await page.waitForFunction(
    () => document.querySelector<HTMLImageElement>(".chat-viewer img")?.naturalWidth,
  );
  await shot("outside-image");
  await page.keyboard.press("Escape");
  for (const [name, message] of [
    ["data", /This file is not text/],
    ["large", /too large/],
    ["gone", /./],
  ] as const) {
    await linkIn(page, name).click();
    assert.match(await viewer.getByRole("alert").innerText(), message);
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "detached" });
  }
  // What is no file of this computer is no link.
  for (const name of ["share", "server", "script"]) assert.equal(await linkIn(page, name).count(), 0);
  await itemsOf(page, "linked");
  await item(page, "Reveal in File Explorer").click();
  await page.getByText("Symlinks are not allowed").waitFor();
  assert.equal(revealed.length, 2);
  assert.equal(await page.evaluate(() => "hacked" in window), false);
  await page.close();
  await host.close();

  // A browser has no file manager to show a file in, and downloads it instead.
  host = start();
  const { origin, hash } = new URL(host.url);
  const chosen = await fetch(origin + "/api/preferences", {
    method: "POST",
    headers: { origin, authorization: "Bearer " + hash.slice(1) },
    body: JSON.stringify(["device", { fileLinks: "editor" }]),
  });
  assert.ok(chosen.ok);
  const other = await visit();
  await linkIn(other, "the shot").waitFor();
  await linkIn(other, "search").click();
  await other.locator(".status-bar").getByText("12:1").waitFor();
  assert.equal(await other.locator(".chat-viewer").count(), 0);
  assert.deepEqual(await itemsOf(other, "the shot"), ["Open", "Download", "Copy path"]);
  const [download] = await Promise.all([
    other.waitForEvent("download"),
    item(other, "Download").click(),
  ]);
  assert.equal(download.suggestedFilename(), "shot.png");
  assert.deepEqual(
    await Bun.file(await download.path()).bytes(),
    await Bun.file(join(notes, "shot.png")).bytes(),
  );

  assert.deepEqual(errors, []);
  console.log("File links hold up. Screenshots in " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
