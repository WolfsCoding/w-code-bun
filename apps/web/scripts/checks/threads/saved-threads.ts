// Run after build:web. What the page and the host send each other to keep threads: a change sends one
// thread, the tool calls of finished turns come when their thread opens, and a turn without a session
// still gets them. No provider is contacted. Screenshots go to the folder given, or artifacts/saved-threads.
import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import type { ToolStep } from "@w-code/agents";
import type { Message, State } from "@w-code/contracts";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
import { savedThreads } from "@w-code/testing/savedThreads";

const shots = resolve(process.argv[2] ?? "artifacts/saved-threads");
await mkdir(shots, { recursive: true });
const project = await fixture();
const command = (id: string, detail: string, output: string): ToolStep => ({
  ...{ id, name: "Command", detail, output, status: "completed", exitCode: 0 },
});
const turn = (id: string, steps: ToolStep[]): Message[] => [
  { role: "user", text: "Run " + id, turnId: id, createdAt: 1000 },
  {
    role: "assistant",
    text: "Finished " + id,
    turnId: id,
    createdAt: 1000,
    finishedAt: 61_000,
    answerStepIndex: steps.length,
    steps,
  },
];
{
  using db = new Database(project.database);
  const { root, data } = db.query("SELECT root,data FROM projects").get() as Record<string, string>;
  const state: State = JSON.parse(data);
  const [first, second] = state.threads;
  first.messages = [
    ...turn("earlier", [command("old", "bun test earlier", "passed")]),
    ...Array.from({ length: 38 }, (_, i) => turn("note-" + i, [])).flat(),
    ...turn("tests", [command("a", "bun test search", "12 pass"), command("b", "bun lint", "clean")]),
    ...turn("build", [command("c", "bun run build", "built in 3 s")]),
  ];
  second.messages = turn("deploy", [command("d", "bun deploy", "the deploy is live")]);
  db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(state), root]);
}
const asked: string[] = [];
const start = () =>
  startHost({
    database: project.database,
    assets: repoPath("dist"),
    run: async ({ prompt }, emit) => {
      asked.push(prompt);
      emit({ type: "tool", value: command("e", "bun check", "all good") });
      emit({ type: "text", value: "Checked." });
    },
  });
let host = start();
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const info = await response.json();
    await route.fulfill({ response, json: { ...info, providers: { codex: true, claude: true } } });
  });
  /** The titles each save sent, and the turns whose tool calls were asked for. */
  const sent: string[][] = [];
  const loaded: string[][] = [];
  page.on("request", (request) => {
    const body = () => JSON.parse(request.postData() ?? "[]");
    if (request.url().endsWith("/api/persist"))
      sent.push(body()[0].threads.map(({ title }: { title: string }) => title));
    if (request.url().endsWith("/api/turnSteps")) loaded.push(body()[0]);
  });
  const shot = (name: string) => page.screenshot({ path: join(shots, name + ".png") });
  const chat = page.locator(".agent-chat");
  const work = chat.locator("details.chat-work");
  const open = (title: string) => page.locator(".threadbar").getByText(title, { exact: true }).click();
  const settled = () =>
    Promise.all([
      page.waitForResponse((response) => response.url().endsWith("/api/persist")),
      page.waitForTimeout(400),
    ]);

  const first = settled();
  await page.goto(host.url);
  await chat.getByText("Finished build").waitFor();
  await first;
  // Only the two turns on the opening page should be in the first request.
  assert.deepEqual(loaded, [["tests", "build"], ["earlier"]]);
  // Showing a thread arranges its editor, and the other four stay out of it.
  assert.deepEqual([...new Set(sent.flat())], ["Improve project search"]);
  await work.first().locator("summary").first().click();
  await chat.locator(".chat-tool-group > summary").first().click();
  await chat.getByText("bun test search").first().waitFor();
  await shot("work");
  await chat.getByText("Load earlier messages").click();
  await work.first().locator("summary").first().click();
  await chat.getByText("bun test earlier").first().waitFor();

  // Another thread brings its own, and going back asks for nothing.
  await open("Add keyboard shortcuts");
  await chat.getByText("Finished deploy").waitFor();
  await open("Improve project search");
  await chat.getByText("Finished build").waitFor();
  assert.deepEqual(loaded, [["tests", "build"], ["earlier"], ["deploy"]]);

  // Without a session the conversation goes along with what its commands printed.
  await open("Add keyboard shortcuts");
  await page.waitForTimeout(500);
  sent.length = 0;
  await page.getByLabel("Message agent").fill("Check it again");
  await page.getByLabel("Message agent").press("Enter");
  await chat.getByText("Checked.").waitFor();
  assert.match(asked[0], /bun deploy\nthe deploy is live/);
  await page.waitForTimeout(500);
  assert.deepEqual([...new Set(sent.flat())], ["Add keyboard shortcuts"]);
  await shot("answered");

  // A draft is saved while someone is still typing it.
  sent.length = 0;
  await page.getByLabel("Message agent").pressSequentially("Look at it ".repeat(8), { delay: 50 });
  assert.deepEqual([...new Set(sent.flat())], ["Add keyboard shortcuts"]);

  // The tool calls of the new turn leave the thread with the next start, and stay in sight.
  await host.close();
  host = start();
  await page.goto(host.url);
  await open("Add keyboard shortcuts");
  await chat.getByText("Checked.").waitFor();
  await work.last().locator("summary").first().click();
  await chat.getByText("bun check").first().waitFor();
  assert.deepEqual(errors, []);
  await host.close();
  using db = new Database(project.database, { readonly: true });
  const threads = savedThreads(db);
  assert.equal(threads.length, 5);
  assert.ok(threads.every(({ messages }) => messages.every(({ steps }) => !steps?.length)));
  assert.equal(db.query("SELECT 1 FROM turnSteps").all().length, 5);
  assert.deepEqual(db.query("PRAGMA journal_mode").values(), [["wal"]]);
  console.log("Saved threads verified. Screenshots in " + shots);
} catch (error) {
  console.error(errors);
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
