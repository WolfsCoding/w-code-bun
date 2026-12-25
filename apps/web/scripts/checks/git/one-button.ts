// Run after build:web. Takes a folder from no Git at all to a pull request with the main Git button.
// Pushes go to a local bare repository, and gh and the model are stand-ins, so nothing leaves this
// computer. Screenshots go to the folder given.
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
const held = join(origin, "hold");
const refused = join(origin, "refuse");
gitIn(profile, "init", "--bare", "-b", "main", origin);
await Bun.write(
  join(origin, "hooks/pre-receive"),
  `#!/bin/sh
while [ -f hold ]; do sleep 0.1; done
[ ! -f refuse ] || { echo "This branch is protected" >&2; exit 1; }
`,
);
if (process.platform !== "win32") gitIn(origin, "config", "core.hooksPath", "hooks");

const bin = join(profile, "bin");
const posted = join(profile, "posted.json");
const created = join(profile, "created.json");
const url = "https://github.com/northstar/orbit.git";
await Bun.write(
  join(bin, "gh.ts"),
  `const args = process.argv.slice(2);
const git = (...args) => Bun.spawnSync(["git", ...args], { stderr: "inherit" });
if (args[0] === "repo") {
  await Bun.write(${JSON.stringify(created)}, JSON.stringify(args));
  git("remote", "add", "origin", ${JSON.stringify(url)});
  process.exit(git("push", "--quiet", "-u", "origin", "HEAD").exitCode);
}
if (args[0] === "auth") {
  console.log("github.com\\n  ✓ Logged in to github.com account northstar (keyring)");
  process.exit();
}
const [method, target] = args.slice(4);
if (method === "POST") {
  if (target !== "repos/northstar/orbit/pulls") throw Error("Unexpected write");
  const pull = await Bun.stdin.json();
  await Bun.write(${JSON.stringify(posted)}, JSON.stringify(pull));
  console.log(JSON.stringify({ number: 285, title: pull.title, draft: pull.draft }));
} else if (target === "repos/northstar/orbit")console.log('{"default_branch":"main"}');
else if (target?.startsWith("repos/northstar/orbit/pulls?")) console.log("[]");
else { console.error("HTTP 404 " + args.join(" ")); process.exit(1); }
`,
);
const compiled = Bun.spawnSync([
  ...[process.execPath, "build", "--compile", join(bin, "gh.ts")],
  ...["--outfile", join(bin, "gh")],
]);
assert.equal(compiled.exitCode, 0, compiled.stderr.toString());
process.env.PATH = bin + delimiter + process.env.PATH;
const gh = Bun.which("gh", { PATH: process.env.PATH });
assert.equal(gh && dirname(resolve(gh)), resolve(bin), "The stand-in for gh is not in use.");

const fake = repoPath("packages/agents/src/fixtures/fake-cli.ts");
let mode = "text";
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  // Without this the host asks the installed CLIs who is signed in.
  run: async () => {},
  generate: (request) => generateTextWith(request, [process.execPath, fake, request.provider, mode]),
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  const failures: string[] = [];
  page.on("pageerror", (e) => {
    if (e.message !== "Canceled") failures.push(e.message);
  });
  page.setDefaultTimeout(8000);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const main = page.locator(".changes-submit button").first();
  const message = page.getByLabel("Commit Message", { exact: true });
  const progress = page.getByRole("region", { name: "Git progress" });
  const step = (state: string, text: string) =>
    progress.locator(`li[data-state="${state}"]`).getByText(text, { exact: true }).waitFor();
  /** Waits until the main button offers this. */
  const offers = (label: string) => main.and(page.getByText(label, { exact: true })).waitFor();
  const settled = () => page.locator('.changes:not([aria-busy="true"])').waitFor();
  const refresh = () => tip(page, "Refresh").click();
  const capture = async (name: string) => {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(700, 600);
    const shot = (suffix: string) =>
      page.screenshot({ path: join(shots, name + suffix + ".png"), animations: "disabled" });
    const theme = (name: string) =>
      page
        .locator(".workbench")
        .first()
        .evaluate((el, name) => el.setAttribute("data-theme", name), name);
    await shot("-dark");
    await page.setViewportSize({ width: 760, height: 824 });
    await shot("-narrow");
    await page.setViewportSize({ width: 1550, height: 824 });
    await theme("light");
    await shot("-light");
    await theme("midnight");
  };
  await page.goto(host.url);
  await tip(page, "Source Control").click();

  // A folder without Git.
  await page.getByText("This folder is not a Git repository.", { exact: true }).waitFor();
  await capture("no-git");
  await button("Initialize Git").click();
  await offers("Commit");
  for (const [key, value] of Object.entries({
    "user.name": "Example",
    "user.email": "example@example.invalid",
    "commit.gpgSign": "false",
    "core.hooksPath": "/dev/null",
    "core.autocrlf": "false",
    ["url." + origin + ".pushInsteadOf"]: url,
  }))
    git("config", key, value);
  git("branch", "-M", "main");
  await write(".env", "TOKEN=example\n");
  await refresh();
  await button("Branch: main").waitFor();
  await page.getByRole("button", { name: "Show Changes .env" }).waitFor();

  // Nothing is checked and nothing is typed.
  await main.click();
  await step("done", "Committed “Ignore case in project search”");
  await progress.getByText("Not committed, because the name suggests secrets: .env").waitFor();
  assert.equal(git("ls-files", ".env"), "");
  assert.match(git("ls-files"), /src\/search\.ts/);
  assert.equal(git("status", "--porcelain"), "?? .env");
  await rm(join(root, ".env"));
  await button("Dismiss").click();
  await progress.waitFor({ state: "detached" });

  // No origin yet.
  await refresh();
  await offers("Publish Repository");
  await main.click();
  const dialog = page.getByRole("dialog", { name: "Publish repository" });
  const name = dialog.getByLabel("Repository", { exact: true });
  await page.waitForFunction(
    (field) => (field as HTMLInputElement).value === "northstar/orbit",
    await name.elementHandle(),
  );
  await capture("publish");
  await name.fill("not a name");
  await dialog.getByRole("button", { name: "Publish", exact: true }).click();
  await dialog.getByRole("alert").getByText("Enter the repository as owner/name.").waitFor();
  assert(!(await Bun.file(created).exists()));
  await name.fill("northstar/orbit");
  await choose(dialog.getByRole("combobox", { name: "Visibility" }), "public");
  await choose(dialog.getByRole("combobox", { name: "Visibility" }), "private");
  await dialog.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByRole("dialog", { name: "Repository published" }).waitFor();
  assert.deepEqual((await Bun.file(created).json()).slice(0, 4), [
    ...["repo", "create", "github.com/northstar/orbit", "--private"],
  ]);
  assert.equal(gitIn(origin, "rev-parse", "main"), git("rev-parse", "HEAD"));
  await button("Close").click();
  await offers("Commit");
  assert(await main.isDisabled());

  // The default branch asks first, and offers a new branch.
  await write("src/tags.ts", "export type Tag = string;\n");
  await refresh();
  await offers("Commit & Push");
  const before = git("rev-parse", "HEAD");
  await main.click();
  const warning = page.getByRole("alertdialog", { name: "Commit & push to main?" });
  await warning.waitFor();
  await capture("default-branch");
  await warning.getByRole("button", { name: "Cancel" }).click();
  await warning.waitFor({ state: "detached" });
  assert.equal(git("rev-parse", "HEAD"), before);
  await main.click();
  await warning.getByRole("button", { name: "Use a new branch" }).click();
  await step("done", "Pushed feature/ignore-case-in-project-search");
  await button("Branch: feature/ignore-case-in-project-search").waitFor();
  assert.equal(git("rev-parse", "main"), before);
  assert.equal(gitIn(origin, "rev-parse", "main"), before);

  // The writing of a message can be stopped. Nothing is staged or committed then.
  await write("src/tags.ts", "export type Tag = string;\nexport type Tags = Tag[];\n");
  await refresh();
  await offers("Commit, Push & PR");
  mode = "hang";
  await main.click();
  await step("running", "Writing the message…");
  await progress.getByRole("button", { name: "Cancel" }).click();
  await progress.getByRole("alert").getByText("Stopped.", { exact: true }).waitFor();
  await settled();
  assert.equal(git("diff", "--cached", "--name-only"), "");
  mode = "text";

  // A push can be stopped. The commit stays, and the rest was not done.
  await Bun.write(held, "");
  await message.fill("Add a list of tags");
  await main.click();
  await step("running", "Pushing…");
  await capture("pushing");
  await progress.getByRole("button", { name: "Cancel" }).click();
  await progress.getByRole("alert").getByText("Stopped.", { exact: true }).waitFor();
  await step("done", "Committed “Add a list of tags”");
  await step("failed", "Push");
  await step("waiting", "Open a pull request");
  assert.equal(git("log", "-1", "--format=%s"), "Add a list of tags");
  assert.notEqual(
    gitIn(origin, "rev-parse", "feature/ignore-case-in-project-search"),
    git("rev-parse", "HEAD"),
  );
  assert.equal(await message.inputValue(), "");
  await rm(held);

  // What is left can be tried again. A refused push says why.
  await offers("Push & Create PR");
  await Bun.write(refused, "");
  await main.click();
  await progress.getByRole("alert").getByText("This branch is protected").waitFor();
  await capture("refused");
  await rm(refused);
  assert(!(await Bun.file(posted).exists()));
  await settled();
  await main.click();
  await step("done", "Opened #285 Case-insensitive search");
  assert.equal(
    gitIn(origin, "rev-parse", "feature/ignore-case-in-project-search"),
    git("rev-parse", "HEAD"),
  );
  assert.deepEqual(await Bun.file(posted).json(), {
    title: "Case-insensitive search",
    body: "- Trim the query first",
    head: "feature/ignore-case-in-project-search",
    base: "main",
    draft: false,
  });
  await button("Open Pull Request #285").waitFor();
  await capture("opened");

  // Commits that only origin has are pulled.
  const other = join(profile, "other");
  gitIn(profile, "clone", "--quiet", "-b", "feature/ignore-case-in-project-search", origin, other);
  await Bun.write(join(other, "notes.md"), "Notes\n");
  gitIn(other, "add", ".");
  gitIn(other, "-c", "user.name=O", "-c", "user.email=o@example.invalid", "commit", "-qm", "Notes");
  gitIn(other, "push", "--quiet");
  git("config", "url." + origin + ".insteadOf", url);
  git("fetch", "--quiet");
  await refresh();
  await offers("Pull");
  await main.click();
  await page.locator(".changes-submit button:disabled").first().waitFor();
  await settled();
  assert.equal(git("rev-parse", "HEAD"), gitIn(other, "rev-parse", "HEAD"));

  // A commit that is ready on main can still go to main after a yes.
  git("switch", "--quiet", "main");
  await write("README.md", "# Orbit\n");
  await refresh();
  await button("Branch: main").waitFor();
  await offers("Commit & Push");
  await message.fill("Describe the project");
  await main.click();
  await warning.getByRole("button", { name: "Commit & push to main" }).click();
  await step("done", "Pushed main");
  assert.equal(gitIn(origin, "rev-parse", "main"), git("rev-parse", "HEAD"));
  assert.equal(git("log", "-1", "--format=%s"), "Describe the project");
  assert.deepEqual(failures, []);
  console.log(
    "One-button check passed: init, publish, new branch, stop, retry, pull request, pull, main.",
  );
} finally {
  await browser.close();
  await host.close();
  await rm(profile, { recursive: true, force: true });
}
