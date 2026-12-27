// Run after build:web. A settled thread keeps its message box and says when it was settled. The
// link there brings it back, and so does a message. No provider is contacted. Screenshots go to
// the folder given, or artifacts/settled.
import { threadActions } from "@w-code/testing/ui";
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import type { Thread } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/settled");
await mkdir(shots, { recursive: true });
const project = await fixture();
const db = new Database(project.database);
const { data } = db.query<{ data: string }, []>("SELECT data FROM projects").get()!;
const saved: { threads: Thread[] } = JSON.parse(data);
const [first, second] = saved.threads;
const settled = { settled: true, pinned: false, settledAt: Date.now() - 17.5 * 3600000 };
Object.assign(first, settled);
Object.assign(second, settled, {
  messages: first.messages,
  queue: [{ id: "waiting", text: "An older message" }],
  queueHeld: true,
});
db.run("UPDATE projects SET data=?", [JSON.stringify(saved)]);
db.close();

const runs: RunInput[] = [];
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "text", value: "Done." });
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1450, height: 900 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const providers = { codex: true, claude: true };
    await route.fulfill({ response, json: { ...(await response.json()), providers } });
  });
  const chat = page.locator(".agent-chat");
  const box = page.getByLabel("Message agent");
  const line = chat.locator(".chat-settled");
  const gone = () => line.waitFor({ state: "detached" });
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  /** Settles the open thread from its menu, which opens another one, and comes back. */
  async function settle(title: string) {
    await threadActions(page);
    await page.getByText("Settle thread", { exact: true }).click();
    await open(title);
  }
  const open = (name: string) =>
    page.locator(".threadbar").getByRole("button", { name, exact: true }).click();
  await page.goto(host.url);

  await line.waitFor();
  assert.equal(await line.innerText(), "Settled 17h ago\n·\nUn-settle");
  assert.equal(await chat.getByText("Restore thread").count(), 0);
  await box.fill("A draft leaves it settled");
  await line.waitFor();
  await shot("settled");
  await page.locator(".threadbar .tb-toggle").click();

  // The link brings it back and keeps the draft.
  await line.getByRole("button", { name: "Un-settle" }).click();
  await gone();
  assert.equal(await box.innerText(), "A draft leaves it settled");
  assert.equal(runs.length, 0);

  // So does a message, which is sent as in any other thread.
  await settle(first.title);
  assert.match(await line.innerText(), /^Settled just now/);
  await box.press("Enter");
  await gone();
  await chat.getByText("Done.", { exact: true }).waitFor();
  assert.match(runs[0].prompt, /A draft leaves it settled$/);
  await shot("sent");

  // A message that joins a waiting queue brings the thread back too.
  await open(second.title);
  await line.waitFor();
  await box.fill("One more");
  const kept = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/persist")) return false;
    const [state]: [{ threads: Thread[] }] = response.request().postDataJSON();
    return state.threads.some((thread) => thread.id === second.id && !thread.settled);
  });
  await box.press("Enter");
  await gone();
  assert.equal(runs.length, 1);

  // Both are back after a reload.
  await kept;
  await page.reload();
  for (const { title } of [first, second]) {
    await open(title);
    await box.waitFor();
    assert.equal(await line.count(), 0, title);
  }
  assert.deepEqual(errors, []);
  console.log("Settled threads take messages. Screenshots: " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
