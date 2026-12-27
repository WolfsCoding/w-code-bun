// Run after build:web. A webhook that checks signatures, passes several filters and ignores repeated
// requests, and the list of its requests. The agent is played by this script.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { automation } from "@w-code/testing/automationApp";

const passed =
  "Webhook requests passed: two filters, a required and kept signing secret, a bad signature, a repeated request, the list of requests with one in full, its thread, the narrow dialog and the light theme.";
await automation("webhook-requests", passed, async (app) => {
  const { page, turns, turn, chat, settings, button, status, shot } = app;
  const secret = "s3cret-from-the-sender";
  await app.row("Improve project search").waitFor();
  await app.tasksPage();
  await button("New task").click();
  const add = app.dialog("New task");
  const field = (label: string) => add.dialog.getByLabel(label, { exact: true });
  const press = (name: string) => add.dialog.getByRole("button", { name, exact: true }).click();
  const problem = (text: string) => add.dialog.getByRole("alert").filter({ hasText: text }).waitFor();
  await field("Name").fill("Triage issues");
  await add.choose("Workspace", "Use the project checkout");
  await add.dialog.getByRole("button", { name: "On webhook" }).click();
  await add.dialog
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Triage {{body.issue.title}}");
  await press("Add filter");
  await field("Filter 1 path").fill("headers.x-github-event");
  await add.choose("Filter 1 test", "is");
  await field("Filter 1 value").fill("issues");
  await press("Add filter");
  await field("Filter 2 path").fill("body.action");
  await press("Add filter");
  await field("Filter 3 path").fill("body.issue");
  await add.choose("Filter 3 test", "exists");
  assert.equal(await field("Filter 3 value").count(), 0);
  await press("Create task");
  await problem("Enter a path such as body.action and a value for filter 2.");
  await field("Filter 2 value").fill("opened, reopened");
  await field("Duplicate request key").fill("{{headers.x-github-delivery}}");
  await field("Require signature").click();
  assert.equal(await field("Header").inputValue(), "x-hub-signature-256");
  assert.equal(await field("Prefix").inputValue(), "sha256=");
  await press("Create task");
  await problem("Enter the signing secret.");
  await field("Secret").fill(secret);
  await field("Filter 1 path").scrollIntoViewIfNeeded();
  await shot("01-filters-dark");
  await field("Secret").scrollIntoViewIfNeeded();
  await shot("02-signature-dark");
  await press("Create task");
  await add.dialog.waitFor({ state: "detached" });

  const edit = app.dialog("Edit task");
  await app.taskAction("Triage issues", "Edit");
  await edit.dialog.getByRole("button", { name: "Copy", exact: true }).click();
  await edit.dialog.getByText("Copied.", { exact: true }).waitFor();
  const url = await page.evaluate(() => navigator.clipboard.readText());
  // The page does not get the secret back, and saving without one keeps it.
  const saved = edit.dialog.getByLabel("Secret", { exact: true });
  assert.equal(await saved.inputValue(), "");
  assert.equal(await saved.getAttribute("placeholder"), "Saved. Type to replace it.");
  await edit.dialog.getByLabel("Runs an hour", { exact: true }).fill("5");
  await page.setViewportSize({ width: 520, height: 900 });
  await edit.dialog.getByLabel("Filter 1 path", { exact: true }).scrollIntoViewIfNeeded();
  await shot("03-narrow-dark");
  await page.setViewportSize({ width: 1450, height: 900 });
  await edit.dialog.getByRole("button", { name: "Save task", exact: true }).click();
  await edit.dialog.waitFor({ state: "detached" });

  async function send(delivery: string, body: unknown, key = secret, event = "issues") {
    const text = JSON.stringify(body);
    const response = await fetch(url, {
      method: "POST",
      body: text,
      headers: {
        "x-github-event": event,
        "x-github-delivery": delivery,
        "x-hub-signature-256": "sha256=" + createHmac("sha256", key).update(text).digest("hex"),
      },
    });
    return response.status;
  }
  const opened = { action: "opened", issue: { title: "Crash on start" } };
  assert.equal(await send("a", opened, "guess"), 401);
  assert.equal(await send("b", opened, secret, "push"), 200);
  assert.equal(await send("c", { ...opened, action: "closed" }), 200);
  assert.equal(await send("d", opened), 202);
  const one = await turn(0);
  assert.match(one.input.prompt, /^Triage <webhook-data-[\w-]+>Crash on start</);
  one.answer("Triaged the crash.");
  await status("Triage issues", "Succeeded");
  assert.equal(await send("d", opened), 200);
  assert.equal(turns.length, 1);

  await app.taskAction("Triage issues", "Deliveries");
  const { dialog } = app.dialog("Deliveries · Triage issues");
  const rows = dialog.getByRole("listitem");
  await rows.nth(4).waitFor();
  const labels = await rows.locator("strong").allTextContents();
  assert.deepEqual(labels, ["Duplicate", "Ran", "Filtered", "Filtered", "Bad signature"]);
  await rows.nth(2).getByText("Filter 2 (body.action) did not match.").waitFor();
  await shot("04-requests-dark");
  // A request that comes in while the list is open appears in it.
  assert.equal(await send("e", opened, "guess"), 401);
  await rows.nth(5).waitFor();
  await rows.nth(2).getByRole("button").click();
  await dialog.getByText("x-github-delivery: d").waitFor();
  await dialog.getByText("x-hub-signature-256: [redacted]").waitFor();
  await dialog.getByText(JSON.stringify(opened)).waitFor();
  await dialog.getByText("Signature verified", { exact: true }).waitFor();
  await dialog.getByText("Prompt sent to the agent", { exact: true }).waitFor();
  await shot("05-request-dark");
  await dialog.getByRole("button", { name: "Open thread", exact: true }).click();
  await chat.getByText("Triaged the crash.", { exact: true }).waitFor();

  await app.tasksPage();
  await app.light();
  await app.taskAction("Triage issues", "Deliveries");
  await rows.nth(5).waitFor();
  await shot("06-requests-light");
});
