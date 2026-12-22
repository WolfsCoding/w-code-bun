// Run after build:web. Messages sent while a turn runs: a steer into a Claude turn, the queue,
// the setting that picks between them, a stop, a reload and a thread in another project.
// The real runner drives a fake CLI that reads stream-json input as Claude does. No provider
// is contacted. Screenshots go to the folder given, or artifacts/steering.
import { chromium, type Route } from "playwright";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { fixture } from "./fixture";
import { choose, tip } from "./ui";
import { createThread } from "../apps/workbench/state";
import { startHost } from "../packages/host";
import { runAgentWith, type RunInput } from "../packages/agents";
import type { Thread } from "../packages/protocol";

const shots = resolve(process.argv[2] ?? "artifacts/steering");
await mkdir(shots, { recursive: true });
const project = await fixture();
const orbit = await realpath(project.root);
const comet = join(await realpath(project.profile), "comet");
await mkdir(comet, { recursive: true });

// The first thread runs Claude and the second stays on Codex. Another project has one thread.
const db = new Database(project.database);
const saved: { threads: Thread[] } = JSON.parse(
  db.query<{ data: string }, [string]>("SELECT data FROM projects WHERE root=?").get(orbit)!.data,
);
Object.assign(saved.threads[0], { provider: "claude", model: "", access: "approval-required" });
db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(saved), orbit]);
const { project: _, ...launch } = createThread("claude", { project: "" });
db.run("INSERT INTO projects VALUES (?,?)", [
  comet,
  JSON.stringify({
    ...saved,
    current: null,
    threads: [
      {
        ...launch,
        title: "Plan the launch",
        messages: [
          { role: "user", text: "When is the launch window?" },
          { role: "assistant", text: "It opens on the fifth." },
        ],
      },
    ],
  }),
]);
db.close();

const review = "Review the search module";
const summary = "Summarize the search module";
const asked = (input: RunInput) => input.prompt.split("Current request:\n").at(-1)!;
const runs: RunInput[] = [];
// A turn whose request starts with "Hold" waits here before its CLI starts.
let hold = Promise.withResolvers<void>();
function release() {
  hold.resolve();
  hold = Promise.withResolvers();
}
// Resolves once a held turn waits.
let holding = Promise.withResolvers<void>();
// Resolves once the fake Claude has started its tool, which is when it reads further messages.
let reading = Promise.withResolvers<void>();
const fake = resolve("packages/agents/fixtures/fake-cli.ts");
const host = startHost({
  database: project.database,
  assets: resolve("dist"),
  run: async (input, emit) => {
    runs.push(input);
    if (asked(input).startsWith("Hold")) {
      holding.resolve();
      await hold.promise;
    }
    const mode = { [review]: "steer", [summary]: "steer-late" }[asked(input)] ?? "ok";
    await runAgentWith(
      input,
      (event) => {
        if (event.type === "tool") reading.resolve();
        emit(event);
      },
      [process.execPath, fake, input.provider, mode],
    );
  },
});
const token = new URL(host.url).hash.slice(1);
async function usage(): Promise<{ input: number; output: number }[]> {
  const response = await fetch(host.origin + "/api/usage", {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + token },
    body: "[]",
  });
  return response.json();
}

const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), providers: { codex: true, claude: true } },
    });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);

  const bar = page.locator(".threadbar");
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const queue = chat.locator(".chat-queue");
  const note = queue.locator(".chat-queue-note");
  const queued = () => queue.locator("span.clip").allInnerTexts();
  const steers = chat.locator(".chat-steer .chat-bubble");
  const button = (name: string) => chat.getByRole("button", { name, exact: true });
  const idle = () => button("Stop agent").waitFor({ state: "detached" });
  const thread = (name: string) => bar.getByRole("button", { name, exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const behavior = settings.getByLabel("Follow-up behavior", { exact: true });
  async function shot(name: string) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  async function send(text: string, key = "Enter") {
    await input.fill(text);
    await input.press(key);
  }
  async function openSetting() {
    await tip(page, "Settings").click();
    await settings.getByRole("button", { name: "Chat", exact: true }).click();
    await behavior.waitFor();
  }
  const closeSettings = () => settings.getByRole("button", { name: "Close", exact: true }).click();

  // The setting starts on Steer.
  await thread("Improve project search");
  await input.waitFor();
  await openSetting();
  assert.equal(await behavior.getAttribute("value"), "steer");
  await shot("setting");
  await closeSettings();

  // Claude, Steer: the button names the steer and the key that queues instead.
  await send(review);
  await reading.promise;
  await input.fill("Then run the tests");
  const steer = button("Steer message");
  assert.equal(await steer.getAttribute("data-tip"), "Steer message · queue it instead with");
  assert.equal(await steer.getAttribute("aria-keyshortcuts"), "Control+Enter");
  await shot("steer-button");
  // Ctrl+Enter does the other thing for this one message.
  await input.press("Control+Enter");
  await queue.getByText("1 queued", { exact: true }).waitFor();
  assert.equal(await note.innerText(), "Starts when this turn completes");
  assert.equal(await steers.count(), 0);
  // Enter sends into the turn. Claude reads it and the same turn goes on.
  await send("Use tabs, not spaces");
  await steers.getByText("Use tabs, not spaces", { exact: true }).waitFor();
  assert.equal(await steers.locator("small").innerText(), "Steer");
  await chat.locator(".answer").getByText("Steered: Use tabs, not spaces", { exact: true }).waitFor();
  // The turn completed, so the queued message starts the next one.
  await chat.locator(".answer").filter({ hasText: "Then run the tests" }).waitFor();
  await idle();
  assert.deepEqual(runs.map(asked), [review, "Then run the tests"]);
  assert.equal(await queue.count(), 0);
  // One turn, one usage row, although Claude was sent two messages.
  assert.deepEqual(
    (await usage()).map(({ input, output }) => [input, output]),
    [[10, 5]],
  );
  // The steer stays in the conversation, above the answer it led to, once the work folds.
  const steered = chat.locator(".chat-agent").filter({ has: page.locator(".chat-steer") });
  assert.equal(await steered.count(), 1);
  assert.equal(await steers.count(), 1);
  const steerBox = (await steers.boundingBox())!;
  const answerBox = (await steered.locator(".answer").last().boundingBox())!;
  assert.ok(steerBox.y < answerBox.y, "The steer is above the answer");
  assert.ok(await steers.isVisible());
  await shot("steered");

  // Codex reads one prompt per turn. Its follow-ups queue and the button says why.
  await thread("Add keyboard shortcuts");
  await send("Hold the shortcut list");
  await button("Stop agent").waitFor();
  await input.fill("Add one for search");
  const codex = button("Queue message");
  assert.equal(
    await codex.getAttribute("data-tip"),
    "Queue message · Codex reads no messages while it works",
  );
  assert.equal(await codex.getAttribute("aria-keyshortcuts"), null);
  await shot("codex-queues");
  await input.press("Enter");
  await queue.getByText("1 queued", { exact: true }).waitFor();
  assert.equal(await tip(queue, "Send into the current turn").count(), 0);
  release();
  await chat.locator(".answer").filter({ hasText: "Add one for search" }).waitFor();
  await idle();
  assert.deepEqual(runs.slice(2).map(asked), ["Hold the shortcut list", "Add one for search"]);

  // The setting flips what Enter does.
  await openSetting();
  await choose(behavior, "queue");
  assert.equal(await behavior.getAttribute("value"), "queue");
  await closeSettings();
  await thread("Improve project search");
  await send("Hold the release notes");
  await button("Stop agent").waitFor();
  await input.fill("Add tests");
  const queues = button("Queue message");
  assert.equal(await queues.getAttribute("data-tip"), "Queue message · steer it instead with");
  assert.equal(await queues.getAttribute("aria-keyshortcuts"), "Control+Enter");
  await input.press("Enter");
  await send("Update the docs");
  await send("Bump the version");
  await queue.getByText("3 queued", { exact: true }).waitFor();
  assert.deepEqual(await queued(), ["Add tests", "Update the docs", "Bump the version"]);

  // Edit the first, move the last up, remove the one now last.
  await tip(queue, "Edit follow-up").first().click();
  await queue.getByRole("textbox", { name: "Edit follow-up" }).fill("Add tests for tags");
  await tip(queue, "Save follow-up").click();
  // An edit pauses the queue so that the turn cannot end and send it half-written.
  assert.equal(await note.innerText(), "Paused");
  await queue.getByRole("button", { name: "Resume", exact: true }).click();
  await tip(queue, "Move up").last().click();
  assert.deepEqual(await queued(), ["Add tests for tags", "Bump the version", "Update the docs"]);
  const persisted = (has: string, lacks = "\0") =>
    page.waitForResponse((response) => {
      const body = response.request().postData() ?? "";
      return response.url().endsWith("/api/persist") && body.includes(has) && !body.includes(lacks);
    });
  const stored = persisted("Add tests for tags", "Update the docs");
  await tip(queue, "Remove follow-up").last().click();
  await queue.getByText("2 queued", { exact: true }).waitFor();
  assert.deepEqual(await queued(), ["Add tests for tags", "Bump the version"]);
  await shot("queue");

  // A reload in the middle keeps the queue on its thread, and the turn is still running.
  await stored;
  await page.reload();
  await queue.getByText("2 queued", { exact: true }).waitFor();
  assert.deepEqual(await queued(), ["Add tests for tags", "Bump the version"]);
  assert.equal(await note.innerText(), "Starts when this turn completes");
  await button("Stop agent").waitFor();
  // The thread in the other project has no queue and no turn.
  await thread("Plan the launch");
  await chat.getByText("It opens on the fifth.", { exact: true }).waitFor();
  assert.equal(await queue.count(), 0);
  assert.equal(await button("Stop agent").count(), 0);
  await thread("Improve project search");
  await queue.getByText("2 queued", { exact: true }).waitFor();

  // The turn completes and the rest runs in order, one turn each.
  const before = runs.length;
  release();
  await chat.locator(".answer").filter({ hasText: "Bump the version" }).waitFor();
  await idle();
  assert.deepEqual(runs.slice(before - 1).map(asked), [
    "Hold the release notes",
    "Add tests for tags",
    "Bump the version",
  ]);
  assert.equal(await queue.count(), 0);

  // A stopped turn starts nothing. The queue waits and says so, also after a reload.
  reading = Promise.withResolvers();
  await send(review);
  await reading.promise;
  await send("Open a pull request");
  await queue.getByText("1 queued", { exact: true }).waitFor();
  const stopped = persisted('"stoppedByUser":true');
  await button("Stop agent").click();
  await idle();
  await note.getByText("Waiting: the last turn was stopped", { exact: true }).waitFor();
  assert.deepEqual(await queued(), ["Open a pull request"]);
  await shot("stopped");
  await stopped;
  await page.reload();
  await note.getByText("Waiting: the last turn was stopped", { exact: true }).waitFor();
  assert.deepEqual(await queued(), ["Open a pull request"]);
  assert.equal(asked(runs.at(-1)!), review);
  // Send now starts it.
  await tip(queue, "Send now").click();
  await chat.locator(".answer").filter({ hasText: "Open a pull request" }).waitFor();
  await idle();
  assert.equal(await queue.count(), 0);

  // With Queue as the default, a queued message can still be sent into a Claude turn.
  reading = Promise.withResolvers();
  await send(review);
  await reading.promise;
  await send("Mind the tabs");
  await queue.getByText("1 queued", { exact: true }).waitFor();
  const turns = runs.length;
  await tip(queue, "Send into the current turn").click();
  await steers.getByText("Mind the tabs", { exact: true }).waitFor();
  await chat.locator(".answer").getByText("Steered: Mind the tabs", { exact: true }).waitFor();
  await idle();
  assert.equal(await queue.count(), 0);
  assert.equal(runs.length, turns);

  // A message sent during Claude's last reply gets a turn of its own in the same run, and
  // the approval that turn asks for is shown and answered.
  const approval = chat.getByRole("group", { name: "Approval required", exact: true });
  await send(summary);
  await chat.locator(".answer").filter({ hasText: "Answer to" }).waitFor();
  await send("Also fix the casing", "Control+Enter");
  await steers.getByText("Also fix the casing", { exact: true }).waitFor();
  await approval.getByText("src/search.ts").waitFor();
  await shot("late-steer-approval");
  await approval.getByRole("button", { name: "Approve", exact: true }).click();
  await chat
    .locator(".answer")
    .getByText("Answer to Also fix the casing, edit made", { exact: true })
    .waitFor();
  await idle();
  assert.equal(await queue.count(), 0);
  assert.equal(runs.length, turns + 1);

  // A steer that reaches the host just after its turn ended starts a turn of its own.
  holding = Promise.withResolvers();
  await send("Hold the changelog");
  await button("Stop agent").waitFor();
  const late = Promise.withResolvers<Route>();
  await page.route("**/api/steer", (route) => late.resolve(route), { times: 1 });
  await send("And tag the release", "Control+Enter");
  const steerCall = await late.promise;
  await holding.promise;
  release();
  await chat.locator(".answer").filter({ hasText: "Hold the changelog" }).waitFor();
  await idle();
  await steerCall.continue();
  await chat.locator(".answer").filter({ hasText: "And tag the release" }).waitFor();
  await idle();
  assert.equal(await queue.count(), 0);
  assert.deepEqual(runs.slice(turns + 1).map(asked), ["Hold the changelog", "And tag the release"]);

  // Every turn ran in the first project. The other project's thread is as it was.
  assert.ok(runs.every((run) => run.cwd === orbit));
  await thread("Plan the launch");
  await chat.getByText("It opens on the fifth.", { exact: true }).waitFor();
  assert.equal(await chat.locator(".chat-user, .chat-agent").count(), 2);
  assert.equal(await queue.count(), 0);
  assert.deepEqual(errors, []);
  console.log("Steer, queue, the other key, the setting, reload, stop and the other project verified.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
