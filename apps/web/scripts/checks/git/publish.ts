// Run after build:web. Commits, pushes and opens a pull request through the real host and Git.
// Pushes go to a local bare repository and gh is a stand-in, so nothing reaches GitHub.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { choose, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { generateTextWith } from "@w-code/agents/textGeneration";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
const { root, profile } = project;
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
function gitIn(cwd: string, ...args: string[]) {
  const proc = Bun.spawnSync(["git", ...args], { cwd, env });
  if (proc.exitCode) throw Error(proc.stderr.toString());
  return proc.stdout.toString().trim();
}
const git = (...args: string[]) => gitIn(root, ...args);
const write = (path: string, content: string) => Bun.write(join(root, path), content);
const origin = join(profile, "origin.git").replaceAll("\\", "/");
gitIn(profile, "init", "--bare", "-b", "main", origin);
git("init", "-b", "main");
for (const [key, value] of Object.entries({
  "user.name": "Example",
  "user.email": "example@example.invalid",
  "commit.gpgSign": "false",
  "core.hooksPath": "/dev/null",
  "core.autocrlf": "false",
  ["url." + origin + ".pushInsteadOf"]: "https://github.com/northstar/orbit.git",
}))
  git("config", key, value);
git("remote", "add", "origin", "https://github.com/northstar/orbit.git");
git("add", ".");
git("commit", "-m", "Start the project");
git("push", "--quiet", "origin", "main", "main:develop");

const bin = join(profile, "bin");
const posted = join(profile, "posted.json");
const stacked = join(profile, "stacked.json");
const noStacks = join(profile, "no-stacks");
await Bun.write(
  join(bin, "gh.ts"),
  `const [, method, target] = [0, process.argv[6], process.argv[7]];
const posted = Bun.file(${JSON.stringify(posted)});
const say = (value) => console.log(JSON.stringify(value));
const tags = { number: 285, title: "Give every project tags" };
const base = (ref) => ({ base: { ref, repo: { default_branch: "main" } } });
if (method === "POST" && target === "repos/northstar/orbit/stacks") {
  if (await Bun.file(${JSON.stringify(noStacks)}).exists()) { console.error("gh: Stacks are off (HTTP 422)"); process.exit(1); }
  await Bun.write(${JSON.stringify(stacked)}, await Bun.stdin.text());
  say({ number: 1 });
} else if (method === "POST") {
  if (target !== "repos/northstar/orbit/pulls") throw Error("Unexpected write");
  const pull = await Bun.stdin.json();
  if (pull.title.includes("fail")) { console.error("gh: Validation Failed (HTTP 422)"); process.exit(1); }
  await Bun.write(posted, JSON.stringify(pull));
  say({ number: pull.base === "main" ? 285 : 286, title: pull.title, draft: pull.draft });
} else if (target === "repos/northstar/orbit") console.log('{"default_branch":"main"}');
else if (/pulls\\?.*head=northstar%3Afeature%2Ftags&/.test(target)) say([{ ...tags, ...base("main") }]);
else if (target.endsWith("/pulls/286")) say({ number: 286, ...base("feature/tags") });
else if (/\\/(pulls|stacks)\\?/.test(target)) say([]);
else { console.error("HTTP 404"); process.exit(1); }
`,
);
const compiled = Bun.spawnSync([
  process.execPath,
  "build",
  "--compile",
  join(bin, "gh.ts"),
  "--outfile",
  join(bin, "gh"),
]);
assert.equal(compiled.exitCode, 0, compiled.stderr.toString());
process.env.PATH = bin + delimiter + process.env.PATH;
const gh = Bun.which("gh", { PATH: process.env.PATH });
assert.equal(gh && dirname(resolve(gh)), resolve(bin), "The stand-in for gh is not in use.");

const fake = repoPath("packages/agents/src/fixtures/fake-cli.ts");
let mode = "text";
const prompts: string[] = [];
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  // Without this the host asks the installed CLIs who is signed in.
  run: async () => {},
  generate(request) {
    prompts.push(request.prompt);
    return generateTextWith(request, [process.execPath, fake, request.provider, mode]);
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  const failures: string[] = [];
  page.on("pageerror", (e) => {
    if (e.message !== "Canceled") failures.push(e.message);
  });
  page.setDefaultTimeout(6000);
  const title = (name: string) => tip(page, name);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const message = page.getByLabel("Commit Message", { exact: true });
  const dialog = page.getByRole("dialog", { name: "Create pull request" });
  async function stage(path: string) {
    await page.getByRole("checkbox", { name: "Stage " + path, exact: true }).check();
    await page.locator('.changes:not([aria-busy="true"])').waitFor();
  }
  const capture = async (name: string) => {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(700, 600);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  await page.goto(host.url);
  await title("Source Control").click();
  await page.getByText("No changes.", { exact: true }).waitFor();
  // The thread already names the project.
  assert.equal(await page.locator(".changes").getByText("orbit", { exact: true }).count(), 0);
  await button("Branch: main").waitFor();

  const fill = (node: string) =>
    page
      .locator(node)
      .first()
      .evaluate((el) => {
        const { backgroundColor, borderTopColor } = getComputedStyle(el);
        return [backgroundColor, borderTopColor];
      });
  for (const node of [".changes-submit button", ".changes-icon"])
    assert.deepEqual(await fill(node), await fill(".changes-commit textarea"), node);

  // Work on main: there is nothing to propose until it is committed.
  await write("src/tags.ts", "export type Tag = string;\n");
  await button("Create Pull Request").click();
  await dialog.getByText("Commit your changes first", { exact: false }).waitFor();
  assert(await dialog.getByRole("button", { name: "Push & create" }).isDisabled());
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  await title("Refresh").click();
  await stage("src/tags.ts");
  await title("Commit Settings").click();
  const settings = page.getByRole("dialog", { name: "Commit Settings" });
  await settings.getByLabel("Sign off commit", { exact: true }).check();
  await settings.getByLabel("Check new TODOs and FIXMEs", { exact: true }).check();
  // Files change while an agent works. The settings must stay open.
  await write("README.md", "# Orbit\n");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByRole("button", { name: "Show Changes README.md" }).waitFor();
  assert(await settings.isVisible());
  await capture("settings");
  await page.keyboard.press("Escape");
  await message.fill("Give every project tags\n\nTags are plain strings.");
  await message.press("Control+Enter");
  await page.waitForFunction(
    (field) => (field as HTMLTextAreaElement).value === "",
    await message.elementHandle(),
  );

  // The commit on main moves to a new branch when it is proposed.
  await button("Create Pull Request").click();
  const heading = dialog.getByLabel("Title", { exact: true });
  await heading.waitFor();
  assert.equal(await heading.inputValue(), "Give every project tags");
  assert.match(await dialog.getByLabel("Description").inputValue(), /^Tags are plain strings\./);
  assert(await dialog.getByRole("button", { name: "Push & create" }).isDisabled());
  await dialog.getByLabel("New branch").fill("feature/tags");
  await choose(dialog.getByRole("combobox", { name: "Base branch" }), "develop");
  await dialog.getByText("against develop", { exact: false }).waitFor();
  await choose(dialog.getByRole("combobox", { name: "Base branch" }), "main");
  await dialog.getByText("against main", { exact: false }).waitFor();
  await dialog.getByLabel("Create as draft").check();
  await dialog.getByText("1 uncommitted file will not", { exact: false }).waitFor();
  await capture("create-pull");

  // Generated text fills what was not typed. Nothing is sent to GitHub.
  const description = dialog.getByLabel("Description");
  const writer = dialog.getByRole("button", { name: "Generate text" });
  mode = "hang";
  await writer.click();
  await dialog.getByRole("button", { name: "Stop generating" }).click();
  await writer.waitFor();
  assert.equal(await heading.inputValue(), "Give every project tags");
  mode = "crash";
  await writer.click();
  await dialog.getByRole("status").getByText("boom", { exact: false }).waitFor();
  mode = "text";
  await heading.fill("My own title");
  await writer.click();
  await page.waitForFunction(
    (field) => (field as HTMLTextAreaElement).value === "- Trim the query first",
    await description.elementHandle(),
  );
  assert.equal(await heading.inputValue(), "My own title");
  await capture("generated-pull");
  await heading.fill("");
  await writer.click();
  await page.waitForFunction(
    (field) => (field as HTMLInputElement).value === "Case-insensitive search",
    await heading.elementHandle(),
  );
  assert.match(prompts.at(-1)!, /Give every project tags[^]*\+export type Tag = string;/);
  assert(!(await Bun.file(posted).exists()));
  await description.fill("Tags are plain strings.");
  await heading.fill("fail once");
  await dialog.getByRole("button", { name: "Push & create" }).click();
  await dialog.getByText("GitHub rejected the request", { exact: false }).waitFor();
  assert.equal(await dialog.getByLabel("Description").count(), 1);
  await heading.fill("Give every project tags");
  await dialog.getByRole("button", { name: "Push & create" }).click();
  await page.getByText("Pull request created", { exact: true }).waitFor();
  await capture("created");
  assert.deepEqual(await Bun.file(posted).json(), {
    title: "Give every project tags",
    body: "Tags are plain strings.",
    head: "feature/tags",
    base: "main",
    draft: true,
  });
  assert.equal(gitIn(origin, "rev-parse", "feature/tags"), git("rev-parse", "HEAD"));
  assert.notEqual(gitIn(origin, "rev-parse", "main"), git("rev-parse", "HEAD"));
  await button("Close").click();
  await button("Open Pull Request #285").waitFor();
  await button("Branch: feature/tags").waitFor();
  assert(await button("Push Branch").isDisabled());

  // Commit & Push updates the same branch.
  await stage("README.md");
  await message.fill("Describe the project");
  await title("Commit Actions").click();
  await capture("commit-menu");
  await page.getByRole("menuitem", { name: "Commit & Push" }).click();
  await page.getByText("No changes.", { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.changes[aria-busy="true"]'));
  assert.equal(gitIn(origin, "rev-parse", "feature/tags"), git("rev-parse", "HEAD"));

  // A commit made elsewhere can be pushed on its own.
  git("commit", "--quiet", "--allow-empty", "-m", "Made in a terminal");
  await title("Refresh").click();
  const ahead = button("Branch: feature/tags").getByLabel("1 ahead");
  await ahead.waitFor();
  await capture("ahead");
  await button("Push Branch").click();
  await ahead.waitFor({ state: "detached" });
  assert.equal(gitIn(origin, "rev-parse", "feature/tags"), git("rev-parse", "HEAD"));

  // A pull request into the branch of another one joins its stack. It is open even if it cannot.
  await Bun.write(noStacks, "");
  for (const [branch, outcome] of [
    ["feature/search", "It is not in a stack: Stacks are off"],
    ["feature/colors", "Stacked on #285."],
  ]) {
    git("switch", "--quiet", "--create", branch, "feature/tags");
    git("commit", "--quiet", "--allow-empty", "-m", "Work on " + branch);
    await title("Refresh").click();
    await button("Branch: " + branch).waitFor();
    await button("Create Pull Request").click();
    await dialog.getByText("against main", { exact: false }).waitFor();
    assert.equal(await dialog.getByLabel(/^Stack on/).count(), 0);
    await choose(dialog.getByRole("combobox", { name: "Base branch" }), "feature/tags");
    const stack = dialog.getByLabel("Stack on #285 Give every project tags");
    await stack.waitFor();
    assert(await stack.isChecked());
    await capture("stack-pull");
    await dialog.getByRole("button", { name: "Push & create" }).click();
    await page.getByText("Pull request created", { exact: true }).waitFor();
    await page.getByRole("status").getByText(outcome, { exact: false }).waitFor();
    await capture(branch.replace("/", "-"));
    assert.equal(await Bun.file(stacked).exists(), branch === "feature/colors");
    await rm(noStacks, { force: true });
    await button("Close").click();
  }
  assert.deepEqual(await Bun.file(stacked).json(), { pull_requests: [285, 286] });
  assert.deepEqual(failures, []);
  console.log(
    "Publish UI passed: settings, pull request from main, retry, commit and push, push, stack.",
  );
} finally {
  await browser.close();
  await host.close();
  await rm(profile, { recursive: true, force: true });
}
