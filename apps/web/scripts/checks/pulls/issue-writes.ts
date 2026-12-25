// Creates and changes GitHub issues in the real app. A stand-in for gh keeps every write here.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fakeGithub, repository, viewer } from "@w-code/testing/fakeGithub";
import { fakeIssue } from "@w-code/testing/fakeIssues";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
const git = (...args: string[]) =>
  assert.equal(Bun.spawnSync(["git", ...args], { cwd: project.root }).exitCode, 0, args.join(" "));
git("init", "-q", "-b", "main");
git("remote", "add", "origin", `https://github.com/${repository}.git`);
const github = await fakeGithub(
  project.profile,
  [],
  [
    fakeIssue(148, "Keyboard focus gets lost after clearing project search", "lena"),
    fakeIssue(147, "Allow pinned projects in the quick switcher", viewer),
  ],
);
const { issues } = github;
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async () => {
    throw Error("Unexpected agent run");
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 900 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const detail = page.locator(".is-detail");
  const pop = page.locator(".is-pop:popover-open");
  const row = (number: number) =>
    page.locator(".is-row").filter({ has: page.getByText("#" + number, { exact: true }) });
  const shot = async (name: string) => {
    if (!process.argv[2]) return;
    await mkdir(process.argv[2], { recursive: true });
    await page.mouse.move(2, 2);
    await page.screenshot({ path: join(process.argv[2], name + ".png"), animations: "disabled" });
  };
  /** Runs a step and waits until the issue was read again after its write. */
  async function written(step: () => Promise<unknown>) {
    const read = page.waitForResponse((response) => response.url().endsWith("/api/issueDetail"));
    await step();
    await (await read).finished();
    return github.writes.at(-1);
  }
  const show = () =>
    page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("button", { name: "Issues", exact: true })
      .click();
  await page.goto(host.url);
  await show();
  await row(148).click();
  const comment = page.getByLabel("Add a comment");

  // A refused comment stays in the box, also over a reload, and is sent once.
  await comment.fill("Focus moves to the page after the button **disappears**.");
  github.refuse("POST issues/148/comments", "You have been blocked from commenting.");
  await comment.press("Control+Enter");
  await page.getByRole("alert").getByText("You have been blocked from commenting.").waitFor();
  await shot("refused");
  github.refuse("POST issues/148/comments");
  await page.reload();
  await show();
  await row(148).click();
  await comment.waitFor();
  assert.equal(await comment.inputValue(), "Focus moves to the page after the button **disappears**.");
  assert.deepEqual(await written(() => button("Comment").click()), {
    name: "POST issues/148/comments",
    input: { body: "Focus moves to the page after the button **disappears**." },
  });
  await detail.locator("article").filter({ hasText: "Focus moves to the page" }).waitFor();
  assert.equal(await comment.inputValue(), "");
  assert.equal(github.writes.length, 1);

  await button("Edit title").click();
  await page.getByLabel("Issue title").fill("Return focus to search after clearing it");
  assert.deepEqual(await written(() => button("Save").click()), {
    name: "PATCH issues/148",
    input: { title: "Return focus to search after clearing it" },
  });
  await page.getByRole("heading", { name: "Return focus to search after clearing it" }).waitFor();
  await row(148).getByText("Return focus to search after clearing it").waitFor();

  // Someone else's edit is not overwritten, and the text is still there to copy.
  await button("Edit description").click();
  const description = page.getByRole("textbox", { name: "Description" });
  await description.fill("My description");
  issues.find(148).body = "Their description";
  await button("Save").click();
  await page.getByText(/The description changed on GitHub since you opened it/).waitFor();
  assert.equal(await description.inputValue(), "My description");
  assert.equal(issues.find(148).body, "Their description");
  await button("Cancel").click();
  await button("Refresh issue").click();
  await page.getByText("Their description").waitFor();
  await button("Edit description").click();
  await description.fill("Our description");
  assert.deepEqual(await written(() => button("Save").click()), {
    name: "PATCH issues/148",
    input: { body: "Our description" },
  });

  // A label added elsewhere since the issue was opened is kept.
  issues.find(148).labels.push("search");
  await button("Change labels").click();
  await pop.getByRole("button", { name: "accessibility" }).click();
  await detail.locator(".is-prop > div > .is-label").filter({ hasText: "accessibility" }).waitFor();
  assert.deepEqual(issues.find(148).labels, ["bug", "search", "accessibility"]);
  await button("Change labels").click();
  await pop.getByRole("button", { name: "bug" }).click();
  await detail
    .locator(".is-prop > div > .is-label")
    .filter({ hasText: "bug" })
    .waitFor({ state: "detached" });
  await button("Change assignees").click();
  await pop.getByRole("button", { name: "kai" }).click();
  await detail.locator(".is-prop > div > .is-actor").filter({ hasText: "kai" }).waitFor();
  assert.deepEqual(issues.find(148).assignees, ["kai"]);

  await button("Issue state, Open").click();
  await pop.getByRole("button").first().waitFor();
  await shot("state");
  assert.deepEqual(await written(() => button("Close as not planned").click()), {
    name: "PATCH issues/148",
    input: { state: "closed", state_reason: "not_planned" },
  });
  await row(148).waitFor({ state: "detached" });
  await button("Issue state, Not planned").click();
  assert.deepEqual(await written(() => button("Reopen issue").click()), {
    name: "PATCH issues/148",
    input: { state: "open" },
  });
  await row(148).waitFor();
  await button("Issue state, Open").waitFor();
  await shot("detail");

  await button("New issue").click();
  const dialog = page.getByRole("dialog", { name: "New issue" });
  await dialog.getByLabel("Title").fill("Search forgets the last query");
  await dialog.getByLabel("Description").fill("Opening a project clears it.");
  await shot("new");
  await dialog.getByRole("button", { name: "Create issue" }).click();
  await page.getByRole("heading", { name: "Search forgets the last query" }).waitFor();
  await row(149).waitFor();
  assert.deepEqual(github.writes.at(-1), {
    name: "POST issues",
    input: { title: "Search forgets the last query", body: "Opening a project clears it.", labels: [] },
  });

  // Someone who may only read can still comment, and edit an issue of their own.
  issues.access.permission = "READ";
  await row(148).click();
  await comment.waitFor();
  for (const name of ["Edit title", "Change labels", "Issue state, Open"])
    assert.equal(await button(name).count(), 0, name);
  await row(147).click();
  await button("Edit title").waitFor();
  assert.equal(await button("Change labels").count(), 0);
  issues.access.archived = true;
  await button("Refresh issue").click();
  await page.getByText(/Read-only/).waitFor();
  assert.equal(await comment.count(), 0);
  await button("Refresh issues").click();
  await button("New issue").waitFor({ state: "detached" });
  await shot("read-only");

  issues.access.archived = false;
  await page.evaluate(() =>
    fetch("/api/preferences", {
      method: "POST",
      headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
      body: JSON.stringify(["device", { mode: "light" }]),
    }),
  );
  await page.reload();
  await show();
  await row(149).click();
  await comment.waitFor();
  await shot("light");
  await page.setViewportSize({ width: 560, height: 820 });
  await page.keyboard.press("Control+b");
  await shot("narrow");
  assert.deepEqual(errors, []);
  console.log("Issue writes passed. Writes to the stand-in:", github.writes.length);
} finally {
  await browser.close();
  await host.close();
  github.close();
  await rm(project.profile, { recursive: true, force: true }).catch(console.warn);
}
