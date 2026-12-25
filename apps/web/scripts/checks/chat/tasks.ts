// Run after build:web. The agent's own task list above the message box: the step it works on, the
// full list, a reload, a stop, the end and the next turn. A scripted agent stands in for the CLI.
// Screenshots go to the folder given, or artifacts/tasks.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { lightMode } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import type { AgentEvent, AgentTask } from "@w-code/agents";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/tasks");
await mkdir(shots, { recursive: true });
const project = await fixture();
const steps = [
  "Read how projects are searched",
  "Compare names and tags without case",
  "Add a test for a tag in capitals, with a project that has several tags and a name that does not match",
  "Run the tests",
];
let emit: (event: AgentEvent) => void = () => {};
let turn = Promise.withResolvers<void>();
/** Reports the list with this many steps done and the next one running. */
const work = (done: number) =>
  emit({
    type: "tasks",
    value: steps.map((text, i): AgentTask => ({
      text,
      status: i < done ? "completed" : i === done ? "running" : "pending",
    })),
  });
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (input, send) => {
    emit = send;
    turn = Promise.withResolvers();
    turn.promise.catch(() => {});
    input.signal.addEventListener("abort", () => turn.reject(Error("Stopped")), { once: true });
    send({ type: "session", value: "s" });
    send({ type: "status", value: "running" });
    if (input.prompt.includes("tags")) {
      send({ type: "text", value: "I will search tags too.", startsMessage: true });
      work(0);
    } else send({ type: "text", value: "Nothing to plan.", startsMessage: true });
    await turn.promise;
    send({ type: "status", value: "done" });
  },
});

const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1450, height: 900 },
    colorScheme: "dark",
    locale: "en-US",
  });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const strip = chat.getByRole("region", { name: "Tasks" });
  const heading = strip.getByRole("button");
  const states = () =>
    strip.locator("li").evaluateAll((items) => items.map((item) => item.dataset.status));
  const says = (text: string) => heading.filter({ hasText: text }).waitFor();
  const stopped = () =>
    chat.getByRole("button", { name: "Stop agent", exact: true }).waitFor({ state: "detached" });
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  async function send(text: string) {
    await input.fill(text);
    await input.press("Enter");
  }

  await page.locator(".threadbar").getByRole("button", { name: "Improve project search" }).click();
  await input.waitFor();
  assert.equal(await strip.count(), 0);
  await send("Search tags too");
  await says(steps[0]);
  work(2);
  await says(steps[2]);
  await strip.getByLabel("2 of 4 completed").waitFor();
  assert.equal((await heading.boundingBox())!.height < 40, true, "A long step stays on one line");
  await shot("folded-dark");
  await heading.click();
  assert.deepEqual(await states(), ["completed", "completed", "running", "pending"]);
  await strip.locator("li").filter({ hasText: steps[2] }).getByLabel("Running").waitFor();
  await shot("open-dark");

  // The running turn tells its list again after a reload.
  await lightMode(page);
  await says(steps[2]);
  await heading.click();
  assert.deepEqual(await states(), ["completed", "completed", "running", "pending"]);
  await shot("open-light");
  await page.setViewportSize({ width: 480, height: 800 });
  await page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { name: "Threads", exact: true })
    .click();
  assert.ok(await chat.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await shot("open-narrow");
  await page.setViewportSize({ width: 1450, height: 900 });

  // Nothing runs any more once the agent is stopped.
  await chat.getByRole("button", { name: "Stop agent", exact: true }).click();
  await stopped();
  assert.deepEqual(await states(), ["completed", "completed", "pending", "pending"]);
  await heading.click();

  // The next turn has no list until its agent makes one, and a finished list says so.
  await send("Thanks");
  await chat.getByText("Nothing to plan.").waitFor();
  assert.equal(await strip.count(), 0);
  turn.resolve();
  await stopped();
  await send("Finish the tags");
  await says(steps[0]);
  work(4);
  await says("All done");
  turn.resolve();
  await stopped();
  await page.reload();
  await says("All done");
  await shot("done-light");
  assert.deepEqual(errors, []);
  console.log("Task list checked. Screenshots in " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
