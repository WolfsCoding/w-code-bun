// Run after build:web. An agent tidies threads with W Code's own tools in the running workbench: it
// renames, groups, snoozes and settles them, waits for one, stops one, changes models and moves
// itself to a worktree. The agent is scripted. Screenshots go to the folder given.
import assert from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { scriptedAgent } from "@w-code/testing/agentFixture";
import { tip } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/agent-threads");
await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
const { profile, database } = project;
const ids: Record<string, string> = {};
{
  using db = new Database(database);
  const row = db.query<{ root: string; data: string }, []>("SELECT * FROM projects").get()!;
  const state = JSON.parse(row.data);
  for (const thread of state.threads) {
    thread.access = "auto";
    ids[thread.title] = thread.id;
  }
  db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(state), row.root]);
}
const agent = scriptedAgent();
let host = startHost({ ...project, assets: repoPath("dist"), run: agent.run });
const browser = await chromium.launch();
const errors: string[] = [];
const call = (tool: string, args: object) => `CALL ${tool} ${JSON.stringify(args)}`;
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme: "dark" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const bar = page.locator(".threadbar");
  const row = (title: string) => bar.locator(".tb-row").filter({ hasText: title });
  const chat = page.locator(".chat-log");
  const input = page.getByRole("textbox", { name: /message/i }).first();
  const capture = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  async function send(said: string, ...lines: string[]) {
    await input.fill([...lines, "SAY " + said].join("\n"));
    await tip(page, "Send message").click();
    await chat.getByText(said, { exact: true }).waitFor();
  }

  // Names and groups reach the sidebar while the turn still runs.
  await row("Improve project search").locator(".tb-open").click();
  const together = [
    call("rename_thread", { title: "Search by tag" }),
    call("group_threads", {
      ...{ threads: [ids["Improve project search"], ids["Organize project tags"]] },
      ...{ group: "Search launch", icon: "🔎" },
    }),
    call("set_thread_model", { thread: ids["Refine dark mode"], provider: "claude", model: "opus-x" }),
    "HOLD open",
    "SAY They belong together now.",
  ];
  await input.fill(together.join("\n"));
  await tip(page, "Send message").click();
  await row("Search by tag").waitFor();
  const group = bar.locator(".tb-group").filter({ hasText: "Search launch" });
  await group.getByText("Organize project tags").waitFor();
  await capture("grouped");
  agent.release("open");
  await chat.getByText("They belong together now.", { exact: true }).waitFor();

  // Another thread works. This one waits for its answer, and stops the next turn there.
  await row("Refine dark mode").locator(".tb-open").click();
  await input.fill("HOLD colors\nSAY The contrast is fine.");
  await tip(page, "Send message").click();
  await row("Refine dark mode").locator('[data-status="Working"]').waitFor();
  await row("Search by tag").locator(".tb-open").click();
  await input.fill(call("wait_for_thread", { thread: ids["Refine dark mode"] }) + "\nSAY Heard it.");
  await tip(page, "Send message").click();
  await row("Search by tag").locator('[data-status="Working"]').waitFor();
  agent.release("colors");
  await chat.getByText("Heard it.", { exact: true }).waitFor();
  assert.match(agent.answers.at(-1)!.text, /"answer": "The contrast is fine\./);
  assert.equal(agent.inputs.find((run) => run.prompt.includes("HOLD colors"))!.model, "opus-x");
  await row("Refine dark mode").locator(".tb-open").click();
  await input.fill("HOLD forever");
  await tip(page, "Send message").click();
  await row("Refine dark mode").locator('[data-status="Working"]').waitFor();
  await row("Search by tag").locator(".tb-open").click();
  await send("Stopped it.", call("stop_thread", { thread: ids["Refine dark mode"] }));
  assert.match(agent.answers.at(-1)!.text, /"turn": "stopped"/);
  await row("Refine dark mode").locator('[data-status="Working"]').waitFor({ state: "detached" });

  // Others are put away at once, and this one when its turn is over.
  await send(
    "Tidied up.",
    call("organize_thread", { thread: ids["Add keyboard shortcuts"], action: "snooze" }),
    call("organize_thread", { thread: ids["Build the activity feed"], action: "settle" }),
  );
  await bar.getByText("Snoozed", { exact: true }).waitFor();
  await row("Build the activity feed").waitFor({ state: "detached" });
  await capture("tidied");

  // It moves to a worktree when its turn ends, and goes on there by itself.
  await send(
    "I go on in a worktree.",
    call("move_thread_to_worktree", { branch: "search-by-tag", next: "SAY Here I am." }),
  );
  await chat.getByText("Here I am.", { exact: true }).waitFor();
  const moved = agent.inputs.at(-1)!;
  const { worktree } = JSON.parse(agent.answers.at(-1)!.text);
  assert.equal(moved.cwd, worktree);
  assert(worktree.startsWith(await realpath(profile)), worktree);
  assert.equal(moved.sessionId, undefined);
  assert.match(moved.prompt, /I go on in a worktree\./);
  await page
    .getByRole("button", { name: /search-by-tag/ })
    .first()
    .waitFor();
  await capture("moved");

  await send("All done.", call("organize_thread", { action: "settle" }));
  await bar
    .locator('.tb-row:has-text("Search by tag") [aria-label="Un-settle Thread"]')
    .waitFor({ state: "attached" });
  await capture("settled");
  assert.deepEqual(
    agent.answers.filter((answer) => answer.isError),
    [],
  );

  // Everything is saved, and the moved thread is there once.
  await host.close();
  host = startHost({ ...project, assets: repoPath("dist"), run: agent.run });
  await page.goto(host.url);
  await group.first().waitFor({ state: "attached" });
  using db = new Database(database, { readonly: true });
  const saved = db
    .query<{ data: string }, []>("SELECT data FROM projects")
    .all()
    .flatMap(({ data }) => JSON.parse(data).threads ?? []);
  assert.equal(saved.length, 5);
  const mine = saved.find((thread) => thread.title === "Search by tag");
  assert.equal(mine.settled, true);
  assert.equal(mine.worktree, worktree);
  assert.deepEqual(errors, []);
  console.log("Agent thread tools verified. Screenshots in " + shots);
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  console.log(agent.answers.slice(-4), errors);
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
