// Run after build:web. A thread with changed files moves to another machine from its menu, is
// read-only here and goes on there. Both hosts run in this process on loopback with a clone each.
// Screenshots go to the folder given, or artifacts/move-thread.
import { chromium, type Page } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { startHost } from "@w-code/server";
import type { Info } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/move-thread");
await mkdir(shots, { recursive: true });
const project = await fixture();
const clone = join(project.profile, "elsewhere", "orbit");
function git(root: string, ...args: string[]) {
  const result = Bun.spawnSync(
    ["git", "-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args],
    { cwd: root },
  );
  assert.ok(result.success, result.stderr.toString());
  return result.stdout.toString().trim();
}
if (!(await Bun.file(join(project.root, ".git/HEAD")).exists()))
  git(project.root, "init", "-qb", "main");
git(project.root, "add", ".");
git(project.root, "commit", "-qm", "Everything so far", "--allow-empty");
await mkdir(join(project.profile, "elsewhere"));
git(project.root, "clone", "-q", ".", clone);
await Bun.write(join(project.root, "src/tags.ts"), "export type Tag = string;\n");
await Bun.write(join(project.root, ".env"), "TOKEN=1\n");

const secrets = new Map<string, SecretStore>();
const prompts: string[] = [];
const machine = (database: string, profile: string, root?: string) =>
  startHost({
    root,
    database,
    assets: repoPath("dist"),
    connect: {},
    run: async ({ prompt }, emit) => {
      prompts.push(prompt);
      emit({ type: "text", value: "I see src/tags.ts here." });
    },
    remote: {
      profile,
      bind: { lan: "127.0.0.1", port: 0 },
      machineSecrets(id) {
        if (!secrets.has(id)) secrets.set(id, memorySecrets());
        return secrets.get(id)!;
      },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
    },
  });
const here = machine(project.database, project.profile);
const awayProfile = join(project.profile, "away");
await mkdir(awayProfile);
const there = machine(join(awayProfile, "state.sqlite"), awayProfile, clone);
async function call(host: typeof here, method: string, ...args: unknown[]) {
  const response = await fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  assert.ok(response.ok, await response.clone().text());
  return response.json();
}
await call(there, "access", { type: "network", mode: "lan" });
const { code } = await call(there, "access", { type: "code" });
const { machines } = await call(here, "machines", { type: "add", link: code.links[0].url });

const browser = await chromium.launch();
const errors: string[] = [];
async function shot(page: Page, name: string) {
  await page.mouse.move(2, 2);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
}
try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 950 },
    locale: "en-US",
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(10_000);
  context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
  const page = await context.newPage();
  await page.goto(here.url);
  const title = "Improve project search";
  await page.locator(".threadbar").getByRole("button", { name: title }).first().click();
  const composer = page.locator(".composer [contenteditable], .composer textarea").first();
  await composer.fill("Add a tag type");
  await page.keyboard.press("Enter");
  await page.getByText("I see src/tags.ts here.", { exact: true }).waitFor();

  await page.getByRole("button", { name: "Thread actions" }).click();
  await shot(page, "menu");
  await page.getByRole("menuitem", { name: "Move or share" }).click();
  await page.getByText("Move to another machine…").click();
  await page.getByRole("option", { name: machines[0].label, exact: true }).waitFor();
  await page.keyboard.press("Escape");
  // The machine the thread is on leads there too. Both have the name of this computer.
  await page.getByRole("button", { name: "Thread actions" }).click();
  await page.getByRole("menuitem", { name: machines[0].label, exact: true }).click();
  await shot(page, "machines");
  await page.getByRole("menuitemradio", { name: machines[0].label, checked: false }).click();
  await page.getByRole("button", { name: "Move thread" }).waitFor();
  await shot(page, "confirm");
  await page.getByRole("button", { name: "Move thread" }).click();
  const banner = page.getByRole("region", { name: "Moved thread" });
  await banner.waitFor();
  assert.match(await banner.innerText(), /main-moved/);
  assert.match(await banner.innerText(), /\.env/);
  assert.equal(await page.locator(".composer").count(), 0, "The thread takes no messages here");
  await shot(page, "moved");
  await page.reload();
  await banner.waitFor();

  const other = await context.newPage();
  await other.goto(there.url);
  await other.locator(".threadbar").getByRole("button", { name: title }).first().click();
  await other.getByText("I see src/tags.ts here.", { exact: true }).waitFor();
  await other.locator(".composer [contenteditable], .composer textarea").first().fill("Use it");
  await other.keyboard.press("Enter");
  await other.getByText("I see src/tags.ts here.", { exact: true }).nth(1).waitFor();
  assert.match(prompts.at(-1)!, /Add a tag type/, "The agent there gets the conversation so far");
  await shot(other, "continued");
  const info: Info = await call(there, "init");
  const moved = info.state.threads.find((thread) => thread.title === title)!;
  assert.equal(git(moved.worktree!, "status", "--porcelain"), "?? src/tags.ts");

  await banner.getByRole("button", { name: "Continue here" }).click();
  await page.locator(".composer").first().waitFor();
  assert.deepEqual(errors, []);
  console.log("Moving a thread works. Screenshots are in " + shots);
} catch (error) {
  for (const [i, open] of browser.contexts()[0].pages().entries()) await shot(open, "failed-" + i);
  throw error;
} finally {
  await browser.close();
  await Promise.all([here.close(), there.close()]);
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
