// Run after build:web. Commands an agent leaves running, in the running workbench: they show above the
// message box, are stopped there, wake the agent, hold a turn open and are moved out of the way of a
// message. The agent is packages/agents/src/fixtures/fake-background.ts, whose commands are real processes.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { draftOf, tip } from "@w-code/testing/ui";
import type { Thread } from "@w-code/contracts";
import { startHost } from "@w-code/server";
import { runAgentWith } from "@w-code/agents";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/background");
await mkdir(shots, { recursive: true });
const project = await fixture();
const { profile, database } = project;
{
  using db = new Database(database);
  const row = db.query<{ root: string; data: string }, []>("SELECT * FROM projects").get()!;
  const state = JSON.parse(row.data);
  for (const thread of state.threads)
    Object.assign(thread, { access: "full-access", provider: "claude", model: "", effort: undefined });
  db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(state), row.root]);
}
const fake = repoPath("packages/agents/src/fixtures/fake-background.ts");
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: (input, emit) => runAgentWith(input, emit, [process.execPath, fake]),
});
const file = (id: string) => join(profile, id);
const end = (id: string) => Bun.write(file(id), "");
const spec = (id: string, description: string) => JSON.stringify({ id, until: file(id), description });
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

const browser = await chromium.launch();
const errors: string[] = [];
const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme: "dark" });
try {
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const row = (title: string) => page.locator(".threadbar [data-thread]").filter({ hasText: title });
  const open = (title: string) => row(title).locator(".tb-open").first().click();
  const chat = page.locator(".chat-log");
  const strip = page.getByRole("region", { name: "Background commands" });
  const input = page.getByRole("textbox", { name: /message/i }).first();
  const said = (text: string) => chat.getByText(text, { exact: true }).last().waitFor();
  const shows = (state: string, title: string) =>
    strip.getByRole("button", { name: new RegExp(`^${state} ${title}`) });
  async function send(label: string, ...lines: string[]) {
    await input.fill(lines.join("\n"));
    await tip(page, label).click();
  }
  /** The process a shown command runs in, as its output says. */
  async function pid(title: string) {
    const button = shows("(Running|Waiting|Waiting on you)", title);
    await button.click();
    const text = await strip
      .getByLabel("Output")
      .filter({ hasText: /pid \d+/ })
      .innerText();
    await button.click();
    const id = Number(/pid (\d+)/.exec(text)![1]);
    assert.ok(alive(id), title + " runs");
    return id;
  }
  const capture = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const steered = page.locator('[aria-label="Steer message"]');
  const idle = () => page.getByRole("button", { name: "Stop agent" }).waitFor({ state: "detached" });

  // The turn ends, and its commands go on.
  await open("Refine dark mode");
  await send(
    "Send message",
    `RUN ${spec("serve", "Start the dev server")}`,
    `RUN ${spec("build", "Build the app")}`,
    "Both are running.",
  );
  await said("Answer to Both are running.");
  await idle();
  const [serve, build] = [await pid("Start the dev server"), await pid("Build the app")];
  await strip.getByText("closing W Code ends all of them too").waitFor();
  await shows("Running", "Start the dev server").click();
  await strip.getByText("bun run serve").waitFor();
  await strip.getByText(`pid ${serve}`).waitFor();
  await capture("running-dark");
  // A page that loads again still shows them.
  await page.evaluate(async () => {
    await fetch("/api/preferences", {
      method: "POST",
      headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
      body: JSON.stringify(["device", { mode: "light" }]),
    });
  });
  await page.reload();
  await shows("Running", "Build the app").click();
  await strip.getByText(`pid ${build}`).waitFor();
  await capture("running-light");
  await page.setViewportSize({ width: 480, height: 800 });
  await page.keyboard.press("Control+b");
  await capture("running-narrow");
  await page.setViewportSize({ width: 1450, height: 900 });
  if (!(await row("Refine dark mode").isVisible())) await page.keyboard.press("Control+b");

  // The end of one gives the agent a turn.
  await end("build");
  await said('Read: Background command "Build the app" completed (exit code 0)');
  await chat.getByText("From a background command").waitFor();
  await idle();
  assert.equal(alive(build), false);
  await capture("woken");

  // A new session would end them, so the message comes back.
  await send("Send message", "/clear");
  const fresh = page.getByText("Your next message starts a fresh session.");
  await fresh.waitFor();
  await send("Send message", "What now?");
  await page.getByText("this change of model, settings or session would end them").first().waitFor();
  await fresh.waitFor();
  assert.equal(await draftOf(input), "What now?");
  assert.ok(alive(serve));
  await page.getByRole("button", { name: "Keep the current session" }).click();
  await tip(page, "Send message").click();
  await said("Answer to What now?");
  await idle();

  // Its Stop ends one, and tells the agent nothing.
  await strip.getByRole("button", { name: "Stop Start the dev server" }).click();
  await strip.waitFor({ state: "detached" });
  assert.equal(alive(serve), false);

  // A turn that waits stays open and still reads messages.
  await open("Organize project tags");
  await send(
    "Send message",
    `RUN ${spec("login", "Sign in to the registry")}`,
    'CALL background_wait {"ids":["login"],"needs_user":true}',
    "Sign in, please.",
  );
  await shows("Waiting on you", "Sign in to the registry").waitFor();
  await row("Organize project tags").getByText("Waiting", { exact: true }).waitFor();
  await capture("waiting");
  await send("Steer message · queue it instead with", "Is it slow?");
  await said("Answer to Is it slow?");
  await end("login");
  await said('Read: Background command "Sign in to the registry" completed (exit code 0)');
  await idle();
  await strip.waitFor({ state: "detached" });
  assert.equal(await chat.getByText("From a background command").count(), 0);

  // A message moves the command that holds it up to the background.
  await open("Build the activity feed");
  await send("Send message", `BLOCK ${spec("stuck", "Run every test")}`, "Moved on.");
  await page.getByRole("button", { name: "Stop agent" }).waitFor();
  await input.fill("Never mind");
  if (await steered.count()) await steered.click();
  else await page.locator('[aria-label="Queue message"]').click({ modifiers: ["Control"] });
  await said("Answer to Moved on.");
  // The answer to it folds away with the work before the last message.
  await chat.getByText("Answer to Never mind").first().waitFor({ state: "attached" });
  await idle();
  const stuck = await pid("Run every test");
  await capture("moved");

  // Stopping the next turn ends it.
  await send("Send message", `BLOCK ${spec("other", "Wait again")}`);
  await page.getByRole("button", { name: "Stop agent" }).click();
  await strip.waitFor({ state: "detached" });
  await idle();
  assert.equal(alive(stuck), false);

  // So does settling the thread, and closing the app.
  await send("Send message", `RUN ${spec("one", "Watch the files")}`);
  await idle();
  const settled = await pid("Watch the files");
  await open("Add keyboard shortcuts");
  await send("Send message", `RUN ${spec("two", "Serve the docs")}`);
  await idle();
  const last = await pid("Serve the docs");
  await row("Build the activity feed").hover();
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      response
        .request()
        .postDataJSON()[0]
        .threads.some((thread: Thread) => thread.settled),
  );
  await row("Build the activity feed").getByRole("button", { name: "Settle" }).click();
  await saved;
  assert.equal(alive(settled), false);
  assert.ok(alive(last));
  await host.close();
  assert.equal(alive(last), false);
  assert.deepEqual(errors, []);
  console.log("Background commands verified. Screenshots in " + shots);
} catch (error) {
  await page.screenshot({ path: join(shots, "failure.png") });
  console.log(errors);
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
