// Stacks, rebases and merges pull requests in the real app. See pullPage.ts. The branches are real
// and live in a local bare repository, which Git uses in place of GitHub.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fakePull } from "@w-code/testing/fakeGithub";
import { pullPage } from "@w-code/testing/pullPage";
import { tip } from "@w-code/testing/ui";

const pulls = [
  { ...fakePull(281, "Give every project tags"), head: "tags" },
  { ...fakePull(282, "Match tags in the project search"), head: "tag-search", base: "tags" },
  { ...fakePull(283, "Show matching tags in the results"), head: "tag-results", base: "tag-search" },
];
await pullPage(pulls, async ({ page, github, root, detail, actions, row, button, last, open, shot }) => {
  const run = (cwd: string, ...args: string[]) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/.test(key)));
    const proc = Bun.spawnSync(["git", ...args], { cwd, env });
    assert.equal(proc.exitCode, 0, args.join(" ") + "\n" + proc.stderr);
    return proc.stdout.toString().trim();
  };
  const git = (...args: string[]) => run(root, ...args);
  const origin = join(root, "..", "origin.git").replaceAll("\\", "/");
  await mkdir(origin, { recursive: true });
  run(origin, "init", "--quiet", "--bare", "-b", "main");
  for (const [key, value] of Object.entries({
    "user.name": "Example",
    "user.email": "example@example.invalid",
    "commit.gpgSign": "false",
    "core.hooksPath": "/dev/null",
    ["url." + origin + ".pushInsteadOf"]: "https://github.com/northstar/orbit.git",
  }))
    git("config", key, value);
  async function commit(name: string) {
    await Bun.write(join(root, name + ".txt"), name + "\n");
    git("add", ".");
    git("commit", "--quiet", "-m", name);
  }
  await commit("start");
  for (const { head } of pulls) {
    git("switch", "--quiet", "--create", head);
    await commit(head);
  }
  git("switch", "--quiet", "main");
  await commit("news");
  git("push", "--quiet", "origin", "main", ...pulls.map(({ head }) => head));
  const refresh = () => {
    for (const pull of pulls) pull.sha = run(origin, "rev-parse", pull.head);
  };
  refresh();

  const dialog = page.getByRole("alertdialog");
  const menu = page.locator(".pr-menu:popover-open");
  const stack = tip(detail, "Stack");

  // Without a stack a layer can be stacked on the ones its branch is based on.
  await open(283);
  await button("Squash and merge").waitFor();
  assert.equal(await stack.count(), 0);
  await tip(actions, "More pull request actions").click();
  await menu.getByRole("button", { name: "Stack on tag-search" }).click();
  await detail.getByText("Layer 3 of 3 in stack").waitFor();
  assert.deepEqual(last(), { name: "POST stacks", input: { pull_requests: [281, 282, 283] } });

  // The list shows the layers too, and does without them where GitHub does not tell.
  const reload = tip(page.locator(".pulls"), "Refresh pull requests");
  github.refuse("layers", "Field 'stack' doesn't exist on type 'PullRequest'");
  await reload.click();
  await tip(row(283), "Layer 3 of 3 in stack").waitFor({ state: "detached" });
  await row(283).getByText("Checks passed").waitFor();
  github.refuse("layers");
  await reload.click();
  await tip(row(283), "Layer 3 of 3 in stack").getByText("3/3").waitFor();
  await tip(row(281), "Layer 1 of 3 in stack").waitFor();

  await stack.click();
  await shot("stack-menu");
  await menu.getByRole("button", { name: /#282/ }).click();
  await detail.getByText("Layer 2 of 3 in stack").waitFor();

  // The rebase works on the remote branches and leaves the checkout alone.
  const mine = git("for-each-ref", "refs/heads");
  await stack.click();
  await menu.getByRole("button", { name: "Rebase stack…" }).click();
  await dialog.getByText("Rebase 3 pull requests onto main?").waitFor();
  await shot("stack-rebase");
  await dialog.getByRole("button", { name: "Rebase stack" }).click();
  await dialog.waitFor({ state: "detached", timeout: 60_000 });
  assert.equal(
    run(origin, "log", "--reverse", "--format=%s", "tag-results"),
    "start\nnews\ntags\ntag-search\ntag-results",
  );
  assert.equal(git("for-each-ref", "refs/heads"), mine);
  assert.equal(git("status", "--porcelain"), "");

  // The page still shows the commits from before, so GitHub's new ones have to be read first.
  refresh();
  await button("Merge stack (2)").click();
  await dialog.getByText("#281 Give every project tags").waitFor();
  await shot("stack-merge");
  await dialog.getByRole("button", { name: "Merge stack" }).click();
  await dialog.getByRole("alert").getByText("The stack changed.").waitFor();
  assert.equal(github.writes.length, 1);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  const read = page.waitForResponse((response) => response.url().endsWith("/api/pull"));
  await tip(detail, "Refresh pull request").click();
  await (await read).finished();

  github.refuse("merge-async", 'Required status check "Build workbench" is failing on #281.');
  await button("Merge stack (2)").click();
  await dialog.getByRole("button", { name: "Merge stack" }).click();
  await dialog.getByRole("alert").getByText("is failing on #281.").waitFor();
  await shot("stack-refused");
  github.refuse("merge-async");
  await dialog.getByRole("button", { name: "Merge stack" }).click();
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(last(), {
    name: "PUT pulls/282/merge-async",
    input: { merge_method: "squash", merge_action: "default", sha: pulls[1].sha },
  });
  assert.deepEqual(
    pulls.map((pull) => pull.state),
    ["MERGED", "MERGED", "OPEN"],
  );
  // The layer below is merged in the list too, and a merged row reports no checks.
  await row(281).filter({ hasNotText: "Checks passed" }).waitFor();
  await stack.click();
  await menu.getByRole("button", { name: /#283/ }).click();
  await button("Merge stack (1)").waitFor();
  await shot("stack-rest");
});
console.log("Stacks: passed.");
