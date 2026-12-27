// Run after build:web. A workflow with three agents this script plays: its dialog, a run from step to
// step, the results, a stop, a schedule, a webhook, a reload and removal.
import assert from "node:assert/strict";
import { automation, asked } from "@w-code/testing/automationApp";

const passed =
  "Workflows passed: the dialog with a warning for each step, a run by hand through three agents, progress, results, threads, a stop, a stopped schedule run, no overlap, a request that reaches a later step, a reload and removal.";
await automation("workflows", passed, async (app) => {
  const { page, turns, turn, advance, chat, settings, button, row, task, status, shot } = app;
  const named = (label: string) => settings.getByLabel(label, { exact: true });
  async function workflowsPage() {
    if (!(await settings.isVisible())) await page.keyboard.press("Control+,");
    await button("Workflows").click();
    await settings.getByText("Pause all schedules", { exact: true }).first().waitFor();
  }
  const steps = settings.getByRole("list", { name: /^Steps of the run on/ });
  const step = (run: number, number: number) =>
    steps
      .nth(run)
      .getByRole("listitem")
      .filter({ hasText: "Step " + number });

  await row("Improve project search").waitFor();
  await page.getByRole("complementary", {name: "Threads"}).waitFor();
  await page.keyboard.press("Control+,");
  await page.getByRole("button", {name:"Labs",exact:true}).click();
  await page.getByRole("switch", {name:"Workflows",exact:true}).click();
  await page.keyboard.press("Escape");
  await workflowsPage();
  await settings.getByText("No workflows", { exact: true }).waitFor();
  await shot("01-empty-dark");
  await button("Add workflow").click();
  const add = app.dialog("Add workflow");
  const group = (number: number) =>
    add.dialog.getByRole("group", { name: "Step " + number, exact: true });
  const prompt = (number: number) => group(number).getByRole("textbox", { name: "Prompt", exact: true });
  async function pick(number: number, label: string, value: string) {
    await group(number).getByLabel(label, { exact: true }).click();
    await app.option(value).click();
  }
  await add.dialog.getByLabel("Name", { exact: true }).fill("Release check");
  assert.equal(await add.dialog.getByLabel("Destination", { exact: true }).count(), 0);
  await prompt(1).fill("List the bugs");
  await pick(1, "Provider", "Claude Code");
  await pick(1, "Permission mode", "Auto-accept edits");
  assert.equal(await prompt(2).inputValue(), "Continue from this result:\n{{previous}}");
  await prompt(2).fill("Check this list: {{previous}}");
  await pick(2, "Provider", "Codex");
  await add.dialog.getByRole("button", { name: "Add step", exact: true }).click();
  // The new step has the agent of the one before it.
  await group(3).getByLabel("Provider", { exact: true }).filter({ hasText: "Codex" }).waitFor();
  await prompt(3).fill("");
  await pick(3, "Permission mode", "Full access");
  await group(3)
    .getByRole("note")
    .filter({ hasText: "Full access runs commands and changes files" })
    .waitFor();
  assert.equal(
    await group(1).getByText("Full access runs commands and changes files", { exact: false }).count(),
    0,
  );
  await add.dialog.getByText("It runs when you start it on the Workflows page.").waitFor();
  await add.dialog.getByRole("button", { name: "Add workflow", exact: true }).click();
  await add.dialog.getByRole("alert").filter({ hasText: "Enter a prompt for step 3." }).waitFor();
  await prompt(3).fill("Fix {{steps.1}} after {{previous}}");
  await add.dialog.getByLabel("Name", { exact: true }).scrollIntoViewIfNeeded();
  await shot("02-dialog-dark");
  await group(3).getByRole("note").scrollIntoViewIfNeeded();
  await shot("03-dialog-steps-dark");
  await add.dialog.getByRole("button", { name: "Add workflow", exact: true }).click();
  await add.dialog.waitFor({ state: "detached" });
  await task("Release check").getByText("By hand · orbit · 3 steps").waitFor();
  await status("Release check", "Runs when you start it");
  // It is not among the scheduled tasks.
  await app.tasksPage();
  await settings.getByText("No scheduled tasks yet", { exact: true }).waitFor();
  await workflowsPage();

  // Each step starts when the one before it is done, with its own agent.
  await named("Run Release check now").click();
  const one = await turn(0);
  assert.equal(one.input.provider, "claude");
  assert.equal(asked(one.input), "List the bugs");
  await status("Release check", "Running step 1");
  assert.equal(turns.length, 1);
  one.answer("Two bugs in **search**.");
  const two = await turn(1);
  assert.equal(two.input.provider, "codex");
  assert.match(
    asked(two.input),
    /^Check this list: <(step-result-\w+)>Two bugs in \*\*search\*\*\.<\/\1>/,
  );
  await status("Release check", "Running step 2");
  await step(0, 1).getByText("Completed").waitFor();
  await step(0, 2).getByText("Running").waitFor();
  await named("Stop Release check").waitFor();
  assert.equal(await named("Run Release check now").count(), 0);
  await shot("04-running-dark");
  two.answer("Agreed.");
  const three = await turn(2);
  assert.equal(three.input.access, "full-access");
  assert.match(asked(three.input), />Two bugs in \*\*search\*\*\.<.* after <[\w-]+>Agreed\.</);
  three.answer("Fixed both.");
  await status("Release check", "Completed");
  await step(0, 1).getByRole("button", { name: "Result of step 1", exact: true }).click();
  await steps.nth(0).getByText("Two bugs in **search**.", { exact: true }).waitFor();
  await step(0, 3).getByRole("button", { name: "Result of step 3", exact: true }).click();
  await steps.nth(0).getByText("Fixed both.", { exact: true }).waitFor();
  await shot("05-results-dark");

  // Every step is a thread of its own.
  await step(0, 2).getByRole("button", { name: "Open thread", exact: true }).click();
  await settings.waitFor({ state: "detached" });
  await chat.getByText("Agreed.", { exact: true }).waitFor();
  for (const number of [1, 2, 3]) await row("Release check · Step " + number).waitFor();
  await shot("06-thread-dark");

  // A stop ends the turn that runs, and no step comes after it.
  await workflowsPage();
  await named("Run Release check now").click();
  (await turn(3)).answer("One bug.");
  const stopped = await turn(4);
  await named("Stop Release check").click();
  await status("Release check", "Stopped: At step 2.");
  assert.equal(stopped.input.signal.aborted, true);
  await step(0, 2).getByText("Stopped", { exact: true }).waitFor();
  await named("Run Release check now").waitFor();
  assert.equal(turns.length, 5);

  // On a schedule. A run that is due while the one before it works is skipped.
  await named("Edit Release check").click();
  const edit = app.dialog("Edit workflow");
  await edit.choose("Repeat", "At an interval");
  await edit.dialog.getByLabel("Interval", { exact: true }).fill("30");
  await edit.choose("Interval unit", "minutes");
  await edit.dialog.getByRole("button", { name: "Save workflow", exact: true }).click();
  await edit.dialog.waitFor({ state: "detached" });
  await task("Release check").getByText("Every 30 minutes · orbit · 3 steps").waitFor();
  await advance(30);
  const due = await turn(5);
  await status("Release check", "Running step 1");
  await advance(60);
  await status("Release check", "Skipped: The previous run was still working.");
  assert.equal(turns.length, 6);
  await named("Stop Release check").click();
  await settings.getByText("Stopped: At step 1.").waitFor();
  assert.equal(due.input.signal.aborted, true);

  // On a webhook, a later step can use the request too.
  await named("Edit Release check").click();
  await edit.choose("Repeat", "On webhook");
  await edit.dialog
    .getByRole("group", { name: "Step 2", exact: true })
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Compare {{previous}} with {{body.title}}");
  await edit.dialog.getByRole("button", { name: "Save workflow", exact: true }).click();
  await edit.dialog.waitFor({ state: "detached" });
  await named("Edit Release check").click();
  const url = edit.dialog.getByLabel("Webhook URL", { exact: true });
  await url.and(edit.dialog.locator('[value^="http"]')).waitFor();
  const address = await url.inputValue();
  await edit.dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  const sent = await fetch(address, { method: "POST", body: JSON.stringify({ title: "Crash" }) });
  assert.equal(sent.status, 202);
  (await turn(6)).answer("No bugs.");
  const compare = await turn(7);
  assert.match(
    asked(compare.input),
    /^Compare <[\w-]+>No bugs\.<\/[\w-]+> with <webhook-data-[\w-]+>Crash</,
  );
  compare.answer("Same.");
  (await turn(8)).answer("Done.");
  await status("Release check", "Completed");

  // The history survives a reload.
  await page.reload();
  await row("Improve project search").waitFor();
  await workflowsPage();
  await status("Release check", "Completed");
  await settings.getByText("On webhook. Completed").waitFor();
  assert.equal(await steps.count(), 4);
  await button("Appearance").click();
  await button("Light").click();
  await page.locator('.workbench[data-theme="light"]').waitFor();
  await workflowsPage();
  await step(0, 1).getByRole("button", { name: "Result of step 1", exact: true }).click();
  await steps.nth(0).getByText("No bugs.", { exact: true }).waitFor();
  await shot("07-history-light");
  await named("Edit Release check").click();
  await edit.dialog.getByRole("group", { name: "Step 3" }).getByRole("note").scrollIntoViewIfNeeded();
  await shot("08-dialog-light");
  await edit.dialog.getByRole("button", { name: "Remove step 3", exact: true }).click();
  // Two steps are the least a workflow has.
  assert.equal(await edit.dialog.getByRole("button", { name: /^Remove step/ }).count(), 0);
  await edit.dialog.getByRole("button", { name: "Save workflow", exact: true }).click();
  await task("Release check").getByText("On webhook · orbit · 2 steps").waitFor();

  await named("Remove Release check").click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Remove workflow", exact: true })
    .click();
  await settings.getByText("No workflows", { exact: true }).waitFor();
  assert.equal(turns.length, 9);
});
