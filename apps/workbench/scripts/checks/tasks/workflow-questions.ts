// Run after build:web. Steps of a workflow that work together, and questions the user answers, with
// agents this script plays.
import assert from "node:assert/strict";
import { automation, asked } from "@w-code/testing/automationApp";

const passed =
  "Workflow questions passed: two steps at once, their results joined, a question with choices and a note, one in free text, what needs the user above the workflows, a notice, narrow and light.";
await automation("workflow-questions", passed, async (app) => {
  const { page, turns, turn, settings, button, row, status, shot } = app;
  async function workflowsPage() {
    if (!(await settings.isVisible())) await page.keyboard.press("Control+,");
    await button("Workflows").click();
    await settings.getByText("Pause all schedules", { exact: true }).first().waitFor();
  }
  await row("Improve project search").waitFor();
  await workflowsPage();
  await button("Add workflow").click();
  const { dialog, choose } = app.dialog("Add workflow");
  const group = (number: number) => dialog.getByRole("group", { name: "Step " + number, exact: true });
  const field = (number: number, name: string) =>
    group(number).getByRole("textbox", { name, exact: true });
  const add = (label: string) => dialog.getByRole("button", { name: label, exact: true });
  await dialog.getByLabel("Name", { exact: true }).fill("Release check");
  await field(1, "Prompt").fill("List the bugs");
  await field(2, "Prompt").fill("Rate {{previous}}");
  await add("Add step").click();
  await field(3, "Prompt").fill("Explain {{previous}}");
  await group(3).getByLabel("Starts", { exact: true }).click();
  await app.option("Together with step 2").click();
  await group(3).getByLabel("Starts", { exact: true }).scrollIntoViewIfNeeded();
  await shot("01-together-dark");
  await add("Add question").click();
  await field(4, "Question").fill("Fix these?\n\n{{previous}}");
  await field(4, "Answers to choose from (optional)").fill("Fix all, Only the first, ");
  await add("Add question").click();
  await field(5, "Question").fill(" ");
  await field(5, "Answers to choose from (optional)").fill("");
  await add("Add step").click();
  await field(6, "Prompt").fill("Do {{steps.4}} for {{previous}}");
  await add("Add workflow").click();
  await dialog.getByText("Enter a question for step 5.", { exact: true }).waitFor();
  await field(5, "Question").fill("Which release is this for?");
  await field(4, "Question").scrollIntoViewIfNeeded();
  await shot("02-question-dark");
  await add("Add workflow").click();
  await dialog.waitFor({ state: "detached" });

  // Steps 2 and 3 start with the result of step 1, and step 4 waits for both.
  const start = () => settings.getByLabel("Run Release check now", { exact: true }).click();
  await start();
  (await turn(0)).answer("Search is slow. Login fails.");
  const pair = [await turn(1), await turn(2)];
  const rate = pair.find((item) => asked(item.input).startsWith("Rate"))!;
  const explain = pair.find((item) => asked(item.input).startsWith("Explain"))!;
  for (const { input } of pair) assert.match(asked(input), />Search is slow\. Login fails\.</);
  await status("Release check", "Running step 2, 3");
  await shot("03-both-dark");
  rate.answer("Login matters most.");
  await status("Release check", "Running step 3");
  assert.equal(turns.length, 3);
  explain.answer("Login fails since the last update.");

  const needs = settings
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Needs you" }) });
  const question = (number: number) =>
    needs.getByRole("form", { name: "Question of step " + number, exact: true });
  await question(4)
    .getByText("Fix these?\n\nLogin matters most.\n\nLogin fails since the last update.", {
      exact: true,
    })
    .waitFor();
  await page
    .getByText("“Release check” asks you something. Answer in Settings, under Workflows.")
    .waitFor();
  await shot("04-choices-dark");
  assert.equal(await button("Resume").count(), 0);
  await question(4).getByLabel("Your answer", { exact: true }).fill("Login first.");
  await question(4).getByRole("button", { name: "Only the first", exact: true }).click();
  await question(5).getByText("Which release is this for?", { exact: true }).waitFor();
  const send = question(5).getByRole("button", { name: "Send answer", exact: true });
  assert.equal(await send.isDisabled(), true);

  // The question is still there after a restart, and so is the way to it.
  await app.restart();
  await page
    .getByText("“Release check” asks you something. Answer in Settings, under Workflows.")
    .waitFor();
  await workflowsPage();
  await page.setViewportSize({ width: 520, height: 900 });
  await question(5).waitFor();
  await shot("05-narrow-dark");
  await page.setViewportSize({ width: 1450, height: 900 });
  await app.light();
  await workflowsPage();
  await question(5).getByLabel("Your answer", { exact: true }).fill("1.4");
  await shot("06-free-text-light");
  await send.click();
  const last = await turn(3);
  assert.match(
    asked(last.input),
    /^Do <([\w-]+)>Only the first\n\nLogin first\.<\/\1> for <\1>1\.4<\/\1>/,
  );
  await needs.waitFor({ state: "detached" });
  last.answer("Fixed the login.");
  await status("Release check", "Completed");

  // A run that pauses because a step failed is listed there too.
  await start();
  (await turn(4)).fail("The service is overloaded");
  await needs.getByText("Paused: Step 1: The service is overloaded").waitFor();
  await shot("07-paused-light");
  await needs.getByRole("button", { name: "End run", exact: true }).click();
  await needs.waitFor({ state: "detached" });
});
