// Checks out pull requests from their page and from the branch menu in the real app. See
// pullPage.ts. Git reaches a bare repository in the test folder through a stand-in for ssh.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fakePull, repository } from "@w-code/testing/fakeGithub";
import { pullPage } from "@w-code/testing/pullPage";
import { tip } from "@w-code/testing/ui";

const own = fakePull(284, "Make project search match names and tags");
const fork = fakePull(285, "Trim the search query", "kai");
const plain = fakePull(286, "Explain the search in the README");
const gone = fakePull(287, "Sort projects by name", "kai");

const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
function git(cwd: string, ...args: string[]) {
  const settings = ["user.name=Orbit", "user.email=orbit@example.invalid", "core.autocrlf=false"];
  const flags = [...settings, "commit.gpgSign=false"].flatMap((setting) => ["-c", setting]);
  const result = Bun.spawnSync(["git", ...flags, ...args], { cwd, env });
  if (result.exitCode) throw Error(result.stderr.toString());
  return result.stdout.toString().trim();
}
const branchOf = (cwd: string) => git(cwd, "branch", "--show-current");

async function prepare(root: string, profile: string) {
  const origin = join(profile, "origin.git").replaceAll("\\", "/");
  git(profile, "init", "-q", "--bare", "-b", "main", origin);
  const action = { name: "Set up", command: "echo ready > ready.txt", runOnWorktreeCreate: true };
  await Bun.write(join(root, "w.json"), JSON.stringify({ scripts: [action] }));
  git(root, "add", ".");
  git(root, "commit", "-qm", "Orbit");
  git(root, "push", "-q", origin, "main");
  async function publish(pull: typeof own, ...refs: string[]) {
    git(root, "switch", "-qc", "theirs", "main");
    await Bun.write(join(root, `notes-${pull.number}.md`), pull.title + "\n");
    git(root, "add", ".");
    git(root, "commit", "-qm", pull.title);
    git(root, "push", "-q", origin, ...refs.map((ref) => "HEAD:refs/" + ref));
    pull.sha = git(root, "rev-parse", "HEAD");
    git(root, "switch", "-q", "main");
    git(root, "branch", "-qD", "theirs");
  }
  await publish(own, `heads/${own.head}`, "pull/284/head");
  await publish(fork, "pull/285/head");
  await publish(plain, `heads/${plain.head}`, "pull/286/head");
  git(root, "remote", "set-url", "origin", `git@github.com:${repository}.git`);
  const ssh = join(profile, "ssh.sh").replaceAll("\\", "/");
  await Bun.write(
    ssh,
    `case "$2" in git-upload-pack*) exec git upload-pack "${origin}" ;; esac\nexit 1\n`,
  );
  Object.assign(process.env, { GIT_SSH_COMMAND: `sh "${ssh}"`, GIT_SSH_VARIANT: "simple" });
}

await pullPage(
  [own, fork, plain, gone],
  async ({ page, root, detail, open, shot }) => {
    const trees = () =>
      git(root, "worktree", "list", "--porcelain")
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length));
    const treeOf = (branch: string) => trees().find((path) => branchOf(path) === branch)!;
    const on = (name: string) =>
      page.getByRole("banner").getByRole("button", { name: "Branch: " + name, exact: true });
    const title = (pull: typeof own) =>
      page.locator(".chat-head").getByText(`#${pull.number} ${pull.title}`);
    const notice = page.locator(".popup.notice");
    const pulls = () =>
      page
        .getByRole("navigation", { name: "Pages" })
        .getByRole("button", { name: "Pull Requests", exact: true })
        .click();
    async function checkout(pull: typeof own, place: string) {
      await open(pull.number);
      await tip(detail, "Check out").click();
      await page.locator(".pr-menu:popover-open").getByRole("button", { name: place }).click();
    }

    // Its own worktree and thread. The project folder and the edit in it stay.
    await Bun.write(join(root, "README.md"), "# Not saved in Git yet\n");
    await open(own.number);
    await tip(detail, "Check out").click();
    await shot("menu");
    await page.keyboard.press("Escape");
    await checkout(own, "In a separate worktree");
    await page.getByRole("button", { name: /^Allow/ }).waitFor();
    await shot("setup");
    await page.getByRole("button", { name: /^Allow/ }).click();
    await title(own).waitFor();
    await on(own.head).waitFor();
    const tree = treeOf(own.head);
    assert.equal(git(tree, "rev-parse", "HEAD"), own.sha);
    assert.equal(branchOf(root), "main");
    assert.equal(git(root, "status", "--short"), "?? README.md");
    await shot("worktree");

    // A second time goes back to the same thread.
    const listed = page
      .getByRole("navigation")
      .or(page.locator(".sidebar"))
      .getByText("#284 Make project");
    const rows = await listed.count();
    assert(rows > 0);
    await pulls();
    await checkout(own, "In a separate worktree");
    await title(own).waitFor();
    assert.equal(trees().length, 2);
    assert.equal(await listed.count(), rows);

    // The code of a fork runs nothing by itself.
    await pulls();
    await checkout(fork, "In a separate worktree");
    await title(fork).waitFor();
    await notice.getByText("comes from a fork").waitFor();
    const theirs = treeOf(`pr-285/${fork.head}`);
    assert.equal(git(theirs, "rev-parse", "HEAD"), fork.sha);
    assert(!existsSync(join(theirs, "ready.txt")));
    await shot("fork");

    // The branch menu takes a number and says why it cannot.
    await page.getByText("Improve project search").first().click();
    await on("main").click();
    const menu = page.getByRole("dialog", { name: "Git branches" });
    const search = menu.getByRole("combobox");
    await search.fill("#287");
    await menu.getByRole("treeitem", { name: "Check out #287 in this repository" }).click();
    await menu.getByRole("alert").getByText("comes from a fork").waitFor();
    await search.fill("#286");
    await menu.getByRole("treeitem", { name: "Check out #286 in this repository" }).waitFor();
    assert.equal(await menu.getByRole("treeitem", { name: /New Branch “/ }).count(), 0);
    await shot("picker");
    await menu.getByRole("treeitem", { name: "Check out #286 in this repository" }).click();
    await on(plain.head).waitFor();
    await title(plain).waitFor();
    await menu.waitFor({ state: "detached" });
    assert.equal(branchOf(root), plain.head);
    assert.equal(await Bun.file(join(root, "README.md")).text(), "# Not saved in Git yet\n");

    // The same page in light and narrow.
    await pulls();
    await open(fork.number);
    await page.evaluate(() => document.querySelector(".workbench")!.setAttribute("data-theme", "light"));
    await tip(detail, "Check out").click();
    await shot("menu-again");
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 760, height: 824 });
    await tip(detail, "Check out").click();
    await shot("menu-narrow");
  },
  { terminal: true, prepare },
);
console.log("Checkout passed: worktree, same thread again, fork, branch menu, edits kept.");
