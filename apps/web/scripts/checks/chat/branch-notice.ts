// Run after build:web. Two threads share a checkout, and its branch changes under one of them: the
// message box says so and checks the old branch out again. The agent is scripted and Git is real.
// Screenshots go to the folder given, or artifacts/branch-notice.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { draftOf, inLight } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/branch-notice");
await mkdir(shots, { recursive: true });
const project = await fixture();
const { root, profile } = project;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
function git(...args: string[]) {
  const identity = ["-c", "user.name=Example", "-c", "user.email=example@example.invalid"];
  const proc = Bun.spawnSync(["git", ...identity, "-c", "commit.gpgSign=false", ...args], {
    cwd: root,
    env,
  });
  if (proc.exitCode) throw Error(proc.stderr.toString());
  return proc.stdout.toString().trim();
}
git("init", "-b", "main");
git("add", ".");
git("commit", "-m", "Start");
git("branch", "feat/tags");

let finish = () => {};
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    const asked = input.prompt.split("\n").at(-1)!;
    // Agents switch branches themselves, in the folder all of the project's threads share.
    if (asked === "Switch") git("switch", "--quiet", "feat/tags");
    if (asked === "Wait") await new Promise<void>((done) => (finish = done));
    emit({ type: "text", value: "Done with " + asked + "." });
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const bar = page.getByRole("complementary", { name: "Threads" });
  const row = (title: string) => bar.locator(".tb-row", { hasText: title });
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const notice = chat.locator(".chat-branch");
  const on = (name: string) =>
    page.getByRole("button", { name: "Branch: " + name, exact: true }).waitFor();
  const [shortcuts, feed] = ["Add keyboard shortcuts", "Build the activity feed"];
  async function open(title: string) {
    await row(title).click();
    await row(title).locator('[aria-current="page"]').waitFor();
  }
  async function send(text: string) {
    await input.fill(text);
    await input.press("Enter");
    if (text !== "Wait") await chat.getByText(`Done with ${text}.`).waitFor();
  }
  const shot = (name: string) => page.screenshot({ path: join(shots, name + ".png") });

  await open(shortcuts);
  await send("Look");
  await on("main");
  await open(feed);
  await send("Switch");
  await on("feat/tags");
  // The thread that switched knows. The other one hears of it once there is something to send.
  await input.fill("Go on");
  assert.equal(await notice.count(), 0);
  await open(shortcuts);
  assert.equal(await notice.count(), 0);
  await input.fill("Go on here");
  await notice.getByText("Branch changed from main").waitFor();
  await notice.getByText("Sending will continue on feat/tags.").waitFor();
  await shot("changed");
  await inLight(page, host.url, () => shot("changed-narrow"));

  // Not while an agent works in the folder.
  const restore = notice.getByRole("button", { name: "Restore branch" });
  await open(feed);
  await send("Wait");
  await open(shortcuts);
  await restore.click();
  await notice.getByText("An agent is working in this folder.").waitFor();
  assert.equal(git("branch", "--show-current"), "feat/tags");
  await shot("busy");
  finish();
  await row(feed).getByText("Working").waitFor({ state: "detached" });
  await restore.click();
  await notice.waitFor({ state: "detached" });
  await on("main");
  assert.equal(git("branch", "--show-current"), "main");
  assert.equal(await draftOf(input), "Go on here");

  // The other thread is now the one that is off its branch. It stays here, and that is settled.
  await open(feed);
  await input.fill("Stay");
  await notice.getByText("Branch changed from feat/tags").waitFor();
  await notice.getByRole("button", { name: "Dismiss branch change notice" }).click();
  assert.equal(await notice.count(), 0);
  await send("Stay");
  await input.fill("More");
  assert.equal(await notice.count(), 0);

  // The notice is about the last run, also after a reload.
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") && response.request().postData()!.includes("Later"),
  );
  await open(shortcuts);
  await input.fill("Later");
  await saved;
  git("switch", "--quiet", "feat/tags");
  await page.reload();
  await notice.getByText("Branch changed from main").waitFor();

  assert.deepEqual(errors, []);
  console.log("A thread heard that its branch changed, and got it back.");
} finally {
  finish();
  await browser.close();
  await host.close();
  await rm(profile, { recursive: true, force: true });
}
