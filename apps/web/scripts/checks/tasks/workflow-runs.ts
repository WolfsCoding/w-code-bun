// Run after build:web. Runs of a workflow that fail, are tried again, pause, go on and outlive a
// restart, with agents this script plays.
import assert from "node:assert/strict";
import { automation, asked } from "@w-code/testing/automationApp";
import { CONTINUE_PROMPT } from "@w-code/contracts/transcript";

const passed =
  "Workflow runs passed: a step tried again after five minutes, a pause when it keeps failing, going on, a pause asked for and taken back, ending a paused run, a turn that goes on after a restart, one that cannot, narrow and light.";
await automation("workflow-runs", passed, async (app) => {
  const { page, turns, turn, advance, chat, settings, button, row, status, shot } = app;
  const named = (label: string) => settings.getByLabel(label, { exact: true });
  async function workflowsPage() {
    if (!(await settings.isVisible())) await page.keyboard.press("Control+,");
    await button("Workflows").click();
    await settings.getByText("Pause all schedules", { exact: true }).first().waitFor();
  }
  const run = (name: string) => button(name).first();
  const step = (number: number) =>
    settings
      .getByRole("list", { name: /^Steps of the run on/ })
      .first()
      .getByRole("listitem")
      .filter({ hasText: "Step " + number });

  await row("Improve project search").waitFor();
  await page.getByRole("complementary", {name: "Threads"}).waitFor();
  await page.keyboard.press("Control+,");
  await page.getByRole("button", {name:"Labs",exact:true}).click();
  await page.getByRole("switch", {name:"Workflows",exact:true}).click();
  await page.keyboard.press("Escape");
  await workflowsPage();
  await button("Add workflow").click();
  const { dialog } = app.dialog("Add workflow");
  const group = (number: number) => dialog.getByRole("group", { name: "Step " + number, exact: true });
  const prompt = (number: number) => group(number).getByRole("textbox", { name: "Prompt", exact: true });
  await dialog.getByLabel("Name", { exact: true }).fill("Release check");
  await prompt(1).fill("List the bugs");
  await prompt(2).fill("Fix {{previous}}");
  await group(2).getByLabel("If it fails", { exact: true }).click();
  await app.option("Try once more, then pause").click();
  await group(2).getByLabel("If it fails", { exact: true }).scrollIntoViewIfNeeded();
  await shot("01-dialog-dark");
  await dialog.getByRole("button", { name: "Add workflow", exact: true }).click();
  await dialog.waitFor({ state: "detached" });

  // Step 2 fails, is tried again after five minutes, and pauses the run when it fails once more.
  await named("Run Release check now").click();
  (await turn(0)).answer("Two bugs.");
  (await turn(1)).fail("The service is overloaded");
  await status("Release check", "Waiting to try step 2 again");
  await step(2).getByText("Next try Mon, Mar 2, 9:05 AM").waitFor();
  await shot("02-retry-dark");
  await advance(5);
  const second = await turn(2);
  assert.match(asked(second.input), /^Fix <([\w-]+)>Two bugs\.<\/\1>/);
  await step(2).getByText("Attempt 2").waitFor();
  second.fail("The service is overloaded");
  await status("Release check", "Paused: Step 2: The service is overloaded");
  await shot("03-paused-dark");
  await run("Resume").click();
  (await turn(3)).answer("Fixed both.");
  await status("Release check", "Completed");
  assert.equal(await button("Resume").count(), 0);

  // A pause waits for the step that works. It can be taken back until then.
  await named("Run Release check now").click();
  const one = await turn(4);
  await run("Pause").click();
  await status("Release check", "Running step 1, then pausing");
  await run("Do not pause").click();
  await run("Pause").click();
  await run("Do not pause").waitFor();
  one.answer("One bug.");
  await status("Release check", "Paused");
  assert.equal(turns.length, 5);
  await run("End run").click();
  await status("Release check", "Stopped: While it was paused.");

  // W Code closes during step 1. The turn goes on in its thread and the next step follows.
  await named("Run Release check now").click();
  await turn(5);
  await status("Release check", "Running step 1");
  await app.restart();
  const resumed = await turn(6);
  assert.equal(asked(resumed.input), CONTINUE_PROMPT);
  assert.equal(resumed.input.sessionId, "session-6");
  await row("Improve project search").waitFor();
  await workflowsPage();
  await status("Release check", "Running step 1");
  resumed.answer("Three bugs.");
  const next = await turn(7);
  assert.match(asked(next.input), />Three bugs\.</);
  // Nothing else continued the thread.
  assert.equal(turns.length, 8);
  await step(1).getByRole("button", { name: "Open thread", exact: true }).click();
  await chat.getByText("Three bugs.", { exact: true }).waitFor();
  await shot("04-continued-dark");

  // With that preference off, the run waits for the user instead.
  await page.keyboard.press("Control+,");
  await button("Maintenance").click();
  const written = page.waitForResponse((response) => response.url().endsWith("/api/preferences"));
  await named("Continue threads after restarts").click();
  await written;
  await app.restart();
  await row("Improve project search").waitFor();
  await workflowsPage();
  await status("Release check", "Paused: Step 2: W Code closed during this step.");
  assert.equal(turns.length, 8);
  await page.setViewportSize({ width: 520, height: 900 });
  await shot("05-narrow-dark");
  await page.setViewportSize({ width: 1450, height: 900 });
  await app.light();
  await workflowsPage();
  await shot("06-paused-light");
  await run("Resume").click();
  (await turn(8)).answer("Fixed all three.");
  await status("Release check", "Completed");
});
