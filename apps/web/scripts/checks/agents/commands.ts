// Run after build:web. The composer's / and $ lists with each agent's own commands and skills,
// /compact, /goal, a skill, a command sent while a turn runs, /clear, and how full the context
// window is. The real adapters drive fake CLIs. No provider is contacted. Screenshots go to the folder given, or artifacts/commands.
import { chromium } from "playwright";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { draftOf, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { agentCommands, runAgentWith, type RunInput } from "@w-code/agents";
import type { Thread } from "@w-code/contracts";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/commands");
await mkdir(shots, { recursive: true });
const project = await fixture();
const orbit = await realpath(project.root);
await Bun.write(join(orbit, ".agents/skills/ship/SKILL.md"), "---\nname: ship\n---\nShip it.\n");

// The first thread runs Codex. The second runs Claude, Supervised.
const db = new Database(project.database);
const saved: { threads: Thread[] } = JSON.parse(
  db.query<{ data: string }, [string]>("SELECT data FROM projects WHERE root=?").get(orbit)!.data,
);
Object.assign(saved.threads[1], { provider: "claude", model: "", access: "approval-required" });
db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(saved), orbit]);
db.close();

const fake = repoPath("packages/agents/src/fixtures/fake-cli.ts");
const runs: RunInput[] = [];
// Resolves once the fake Codex works on its tool, which is when it reads further messages.
const working = Promise.withResolvers<void>();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    runs.push(input);
    const mode =
      {
        "Work on it": "steer",
        "How full": "usage",
        "/compact": input.provider === "claude" ? "compact" : "ok",
      }[input.prompt] ?? "ok";
    await runAgentWith(
      input,
      (event) => {
        if (mode === "steer" && event.type === "tool") working.resolve();
        // The fake reports a nearly empty window.
        emit(event.type === "context" ? { ...event, value: { ...event.value, used: 229000 } } : event);
      },
      [process.execPath, fake, input.provider, mode],
    );
  },
  commands: (provider, scope) =>
    agentCommands(provider, scope, [process.execPath, fake, provider, "commands"]),
});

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

  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const list = page.getByRole("listbox", { name: "Suggestions" });
  const names = () => list.locator("button span").allInnerTexts();
  const answer = (text: string) => chat.locator(".answer").filter({ hasText: text });
  const button = (name: string) => chat.getByRole("button", { name, exact: true });
  const idle = () => button("Stop agent").waitFor({ state: "detached" });
  const thread = (name: string) =>
    page.locator(".threadbar").getByRole("button", { name, exact: true }).click();
  async function shot(name: string) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  async function send(text: string) {
    await input.fill(text);
    await input.press("Enter");
  }

  // Codex: its commands and skill follow the composer's own, and the project's skill comes last.
  await thread("Improve project search");
  await input.fill("/");
  await list.getByText("/goal", { exact: true }).waitFor();
  await list.getByText("$ship", { exact: true }).waitFor();
  assert.deepEqual(await names(), [
    ...["/model", "/attach", "/secret", "/actions", "/permissions", "/fork", "/side", "/btw", "/clear"],
    ...["/compact", "/goal", "/tidy", "$ship"],
  ]);
  await shot("codex-list");
  await input.fill("/skill:");
  assert.deepEqual(await names(), ["/tidy", "$ship"]);
  // In the middle of a message the agent would not run them.
  await input.fill("Look at /");
  await list.getByText("$ship", { exact: true }).waitFor();
  assert.deepEqual(await names(), ["/model", "/attach", "/secret", "$ship", "$tidy"]);

  // ":" puts the text of a skill into the message, and leaves a smiley alone.
  await input.fill("Fine :)");
  assert.equal(await list.count(), 0);
  await input.fill("First :sh");
  await list.getByRole("option", { name: ":ship Project", exact: true }).waitFor();
  await shot("skill-text");
  await input.press("Enter");
  await list.waitFor({ state: "detached" });
  await page.waitForFunction(() =>
    document.querySelector(".composer")!.textContent!.includes("Ship it."),
  );
  assert.equal(await draftOf(input), "First Ship it.");

  // /secret opens the dialog, also in the middle of a message.
  await input.fill("Use /secr");
  await input.press("Enter");
  await page.getByRole("dialog").getByText("secret", { exact: false }).first().waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.equal(await draftOf(input), "Use ");

  // The saved conversation has no session yet, so a command would run without it.
  await input.fill("/compact ");
  await input.press("Enter");
  await chat.getByRole("alert").getByText("Send a message first.", { exact: false }).waitFor();
  assert.equal(runs.length, 0);
  await send("Hi there");
  await answer("Hi there").waitFor();
  await idle();
  assert.ok(runs[0].prompt.startsWith("Earlier conversation for context:"));

  // Enter completes a name that is not whole, and sends one that is.
  await input.fill("/comp");
  await input.press("Enter");
  assert.equal(await draftOf(input), "/compact ");
  await send("/compact");
  await answer("Compacted the conversation.").waitFor();
  await idle();
  assert.equal(runs[1].prompt, "/compact");
  assert.equal(runs[1].sessionId, "thread-1");

  await send("/goal Reach the end");
  await answer("Goal reached").waitFor();
  await idle();
  await chat.locator(".chat-work summary").last().click();
  await chat.getByText("Goal set: Reach the end").waitFor();
  await shot("codex-goal");

  // Context usage is available on the model without a meter below the composer.
  const context = chat.locator(".compose-tools .model");
  assert.equal(await context.getAttribute("aria-description"), null);
  await send("How full");
  await idle();
  assert.equal(await chat.getByRole("meter", { name: "Context window" }).count(), 0);
  assert.equal(
    await context.getAttribute("aria-description"),
    "Context: 84% used · 229,000 of 272,000 tokens",
  );
  await context.locator("[data-tip^='Context:']").hover();
  await page.getByRole("tooltip").getByText("229,000 of 272,000", { exact: false }).waitFor();
  await page.screenshot({ path: join(shots, "context.png"), animations: "disabled" });

  // Codex gets the skill itself, not only its name.
  await send("/tidy src");
  await answer("/skills/tidy/SKILL.md").waitFor();
  await idle();

  // A command is not sent into a running turn. It waits for the end.
  await send("Work on it");
  await working.promise;
  await input.fill("/compact");
  const queues = button("Queue message");
  assert.equal(
    await queues.getAttribute("data-tip"),
    "Queue message · A command needs a turn of its own",
  );
  await input.press("Enter");
  await chat.locator(".chat-queue").getByText("/compact", { exact: true }).waitFor();
  // /clear would also reach the messages that still wait.
  await send("/clear");
  await chat.getByRole("alert").getByText("Finish queued turns", { exact: false }).waitFor();
  await input.fill("Use tabs");
  await input.press("Control+Enter");
  await answer("Steered: Use tabs").waitFor();
  await answer("Compacted the conversation.").nth(1).waitFor();
  await idle();

  // /clear: the next message starts a session that is told nothing. It can be taken back.
  const note = chat.getByRole("status").filter({ hasText: "starts a fresh session" });
  await send("/clear");
  await note.waitFor();
  await tip(chat, "Keep the current session").click();
  await note.waitFor({ state: "detached" });
  await send("/clear");
  await note.waitFor();
  assert.equal(await context.getAttribute("aria-description"), null);
  assert.equal(await draftOf(input), "");
  await shot("clear");
  const before = runs.length;
  await send("What now?");
  await answer("What now?").waitFor();
  await idle();
  assert.equal(runs[before].prompt, "What now?");
  assert.equal(runs[before].sessionId, undefined);
  await note.waitFor({ state: "detached" });
  const divider = chat.getByRole("separator").filter({ hasText: "New session" });
  assert.equal(await divider.count(), 1);
  await shot("cleared");
  await send("And then?");
  await answer("And then?").waitFor();
  await idle();
  assert.equal(runs.at(-1)!.sessionId, "thread-1");

  // Claude, Supervised: /goal needs a hook, which the mode does not run, so it is not offered.
  await thread("Add keyboard shortcuts");
  await input.fill("/");
  await list.getByText("/tidy", { exact: true }).waitFor();
  assert.deepEqual((await names()).slice(9), ["/tidy", "/compact", "$ship"]);
  assert.equal(await list.getByText("[files] · Tidy the code (user)", { exact: true }).count(), 1);
  await shot("claude-list");
  await input.fill("$ti");
  await list.getByText("$tidy", { exact: true }).click();
  assert.equal(await draftOf(input), "/tidy ");
  await send("/compact");
  await answer("Compacted the conversation.").waitFor();
  await idle();

  await page.reload();
  await thread("Improve project search");
  await divider.waitFor();
  assert.deepEqual(errors, []);
  console.log("Command lists, /compact, /goal, a skill, a queued command and /clear verified.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
