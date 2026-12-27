import assert from "node:assert/strict";
import { automation } from "@w-code/testing/automationApp";

await automation(
  "task-templates",
  "Scheduled task templates, scheduling controls and actions passed.",
  async (app) => {
    const { page, settings, button, taskAction, shot } = app;
    await app.row("Improve project search").waitFor();
    await app.tasksPage();
    await shot("01-empty");
    const templates = button("Use template");
    assert.equal(await templates.count(), 3);
    const { dialog, choose } = app.dialog("New task");
    const field = (label: string) => dialog.getByLabel(label, { exact: true });
    const press = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
    await templates.nth(1).click();
    assert.equal(await field("Name").inputValue(), "Triage new issues");
    assert.equal(await field("Run at").inputValue(), "09:30");
    assert.equal(await field("Days to run").locator("[aria-pressed=true]").count(), 5);
    await shot("02-editor");
    await press("Cancel");
    await templates.last().click();
    assert.equal(await field("Run every").inputValue(), "360");
    await press("Cancel");
    await templates.first().click();
    assert.equal(await field("Name").inputValue(), "Nightly dependency check");
    assert.equal(
      await field("Prompt").inputValue(),
      "Update outdated dependencies and open a PR if tests pass.",
    );
    assert.equal(await field("Run at").inputValue(), "02:00");
    assert.equal(await field("Days to run").locator("[aria-pressed=true]").count(), 7);
    await choose("Workspace", "Use the project checkout");
    await press("Once");
    assert.equal(await field("Run on").inputValue(), "2026-03-02T10:00");
    await press("Every interval");
    await field("Run every").fill("1.5");
    await field("Enabled").click();
    await shot("03-schedule");
    await press("Create task");
    await dialog.waitFor({ state: "detached" });
    const title = "Nightly dependency check";
    await app.status(title, "Every 90 sec · Paused");
    await button("Actions for " + title).click();
    await shot("04-menu");
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const edit = app.dialog("Edit task");
    assert.equal(await edit.dialog.getByLabel("Run every").inputValue(), "1.5");
    await edit.dialog.getByRole("button", { name: "Cancel" }).click();
    await settings.getByLabel("Enable " + title, { exact: true }).click();
    await app.status(title, "Next run");
    await app.advance(1.5);
    const turn = await app.turn(0);
    assert.equal(turn.input.prompt, "Update outdated dependencies and open a PR if tests pass.");
    turn.answer("Done");
    await app.status(title, "Succeeded");
    await shot("05-task");
    await taskAction(title, "Delete");
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    await taskAction(title, "Delete");
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
    await templates.first().waitFor();
  },
);
