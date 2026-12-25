// Run after build:web. Scheduled tasks that work in worktrees of their own, set them up, post in one
// thread with fresh sessions and ask a gate script first. The agent is played by this script.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { automation } from "@w-code/testing/automationApp";

const passed =
  "Task worktrees passed: a chosen base, the setup action, a branch per run, a missing branch, one thread with fresh sessions in one worktree, a gate script, the narrow dialog and a workflow that shares its worktree.";
await automation("task-worktrees", passed, async (app) => {
  const { page, project, turns, turn, advance, settings, button, task, status, shot, dialog } = app;
  const git = (...args: string[]) => {
    const done = Bun.spawnSync(["git", ...args], { cwd: project.root });
    assert.equal(done.exitCode, 0, done.stderr.toString());
    return done.stdout.toString().trim();
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  await Bun.write(
    join(project.root, "w.json"),
    JSON.stringify({
      scripts: [
        { name: "Install", command: "echo ready> ready.txt", runOnWorktreeCreate: true, async: false },
      ],
    }),
  );
  git("add", ".");
  git("commit", "-qm", "First");
  git("branch", "steady");
  /** Calls the host as the page does. */
  const ask = (method: string, ...args: unknown[]) =>
    page.evaluate(
      async ({ method, args }) => {
        const response = await fetch("/api/" + method, {
          method: "POST",
          headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
          body: JSON.stringify(args),
        });
        if (!response.ok) throw Error(await response.text());
        return response.json();
      },
      { method, args },
    );
  const { projects } = await ask("init");
  const [{ id }] = projects;
  const { actions } = await ask("projectConfig", id);
  await ask("allowActions", id, actions);

  await app.tasksPage();
  await button("Add task").click();
  const add = dialog("Add scheduled task");
  const field = (label: string) => add.dialog.getByLabel(label, { exact: true });
  await field("Name").fill("Nightly fixes");
  await field("Prompt").fill("Fix one flaky test");
  await add.choose("Workspace", "New worktree");
  await field("Base branch").click();
  await app.option("steady").click();
  await add.dialog.getByText("Each run gets a worktree on a new branch.").waitFor();
  await add.choose("Repeat", "At an interval");
  await field("Interval").fill("30");
  await add.choose("Interval unit", "minutes");
  await field("Workspace").scrollIntoViewIfNeeded();
  await shot("01-worktree-dark");
  await field("Gate script (optional)").scrollIntoViewIfNeeded();
  await shot("02-gate-dark");
  await add.dialog.getByRole("button", { name: "Add task", exact: true }).click();
  await add.dialog.waitFor({ state: "detached" });
  await task("Nightly fixes").getByText("New worktree").waitFor();

  await advance(30);
  const one = await turn(0);
  assert.notEqual(one.input.cwd, project.root);
  assert.ok(existsSync(join(one.input.cwd, "ready.txt")), "The setup ran before the agent");
  assert.match(git("branch", "--list"), /nightly-fixes-2026-03-02/);
  one.answer("Fixed.");
  await status("Nightly fixes", "Completed");
  await advance(60);
  const two = await turn(1);
  assert.notEqual(two.input.cwd, one.input.cwd);
  assert.match(git("branch", "--list"), /nightly-fixes-2026-03-02-2/);
  two.answer("Nothing left.");
  await status("Nightly fixes", "Last run just now: Completed");
  git("branch", "-D", "steady");
  await advance(90);
  await status("Nightly fixes", "Skipped: There is no branch steady anymore.");
  await task("Nightly fixes").getByText("Recent runs").click();
  await shot("03-runs-dark");

  // One thread keeps its worktree, and every run in it knows nothing of the others.
  const edit = dialog("Edit scheduled task");
  await settings.getByLabel("Edit Nightly fixes", { exact: true }).click();
  await edit.dialog.getByLabel("Base branch", { exact: true }).fill("");
  await edit.choose("Destination", "One thread, fresh session each run");
  await edit.dialog.getByLabel("Gate script (optional)", { exact: true }).fill("cd go");
  await page.setViewportSize({ width: 520, height: 900 });
  await edit.dialog.getByLabel("Destination", { exact: true }).scrollIntoViewIfNeeded();
  await shot("04-narrow-dark");
  await page.setViewportSize({ width: 1450, height: 900 });
  await edit.dialog.getByRole("button", { name: "Save task", exact: true }).click();
  await edit.dialog.waitFor({ state: "detached" });
  await advance(120);
  await status("Nightly fixes", "Skipped: The gate script did not let it start.");
  assert.equal(turns.length, 2);
  await Bun.write(join(project.root, "go", "now.txt"), "");
  await advance(150);
  const three = await turn(2);
  three.answer("First.");
  await status("Nightly fixes", "Last run just now: Completed");
  await Bun.write(join(three.input.cwd, "go", "now.txt"), "");
  await advance(180);
  const four = await turn(3);
  assert.equal(four.input.cwd, three.input.cwd);
  assert.equal(four.input.sessionId, undefined);
  assert.equal(four.input.prompt, "Fix one flaky test");
  four.answer("Second.");
  await status("Nightly fixes", "Last run just now: Completed");
  await task("Nightly fixes").getByRole("button", { name: "Open thread" }).first().click();
  await app.chat.getByText("Second.", { exact: true }).waitFor();
  await app.chat.getByText("First.", { exact: true }).waitFor();
  await shot("05-thread-dark");

  // The steps of a workflow run share one worktree.
  await page.keyboard.press("Control+,");
  await button("Workflows").click();
  await button("Add workflow").click();
  const flow = dialog("Add workflow");
  await flow.dialog.getByLabel("Name", { exact: true }).fill("Release");
  await flow.dialog
    .getByRole("group", { name: "Step 1", exact: true })
    .getByLabel("Prompt", { exact: true })
    .fill("Write the notes");
  await flow.choose("Workspace", "New worktree");
  await flow.dialog.getByRole("button", { name: "Add workflow", exact: true }).click();
  await flow.dialog.waitFor({ state: "detached" });
  await settings.getByLabel("Run Release now", { exact: true }).click();
  const five = await turn(4);
  five.answer("Notes.");
  const six = await turn(5);
  assert.notEqual(five.input.cwd, project.root);
  assert.equal(six.input.cwd, five.input.cwd);
  six.answer("Done.");
  await status("Release", "Completed");
  await app.light();
  await shot("06-tasks-light");
});
