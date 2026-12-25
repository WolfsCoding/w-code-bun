// Run after build:web. The offer to compact a long Claude thread that was idle until its cache
// expired: Compact sends /compact first and the message after it, Keep sends the message as it
// is, and the setting turns the offer off. The real adapter drives a fake CLI. No provider is
// contacted. Screenshots go to the folder given, or artifacts/compaction.
import { chromium } from "playwright";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import { runAgentWith } from "@w-code/agents";
import type { Message, Thread } from "@w-code/contracts";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/compaction");
await mkdir(shots, { recursive: true });
const project = await fixture();
const orbit = await realpath(project.root);
const hour = 3_600_000;
const talk = (finishedAt: number): Message[] => [
  { role: "user", text: "Read the whole project", turnId: "old" },
  {
    role: "assistant",
    text: "I read it.",
    turnId: "old",
    finishedAt,
    context: { used: 229000, window: 1_000_000, cache: hour },
  },
];
const db = new Database(project.database);
const saved: { threads: Thread[]; current: string } = JSON.parse(
  db.query<{ data: string }, [string]>("SELECT data FROM projects WHERE root=?").get(orbit)!.data,
);
const [stale, kept, warm] = saved.threads;
for (const thread of [stale, kept, warm])
  Object.assign(thread, { provider: "claude", model: "", sessionId: "sess-1", tabs: [], active: "" });
stale.messages = talk(Date.now() - 2 * hour);
kept.messages = talk(Date.now() - 2 * hour);
warm.messages = talk(Date.now());
saved.current = stale.id;
db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(saved), orbit]);
db.close();

const fake = repoPath("packages/agents/src/fixtures/fake-cli.ts");
const prompts: string[] = [];
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: (input, emit) => {
    prompts.push(input.prompt);
    const mode = input.prompt === "/compact" ? "compact" : "ok";
    return runAgentWith(input, emit, [process.execPath, fake, input.provider, mode]);
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
async function open(colorScheme: "dark" | "light") {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme });
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.providers = { codex: true, claude: true };
    if (colorScheme === "light") json.state.theme = "light";
    await route.fulfill({ response, json });
  });
  return page;
}
try {
  const page = await open("dark");
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const chip = chat.getByRole("button", { name: "Compact 229K tokens of history before sending" });
  const show = (thread: Thread) =>
    page.locator(".threadbar, .sidebar").first().getByText(thread.title, { exact: true }).click();
  const shot = async (on: typeof page, name: string) => {
    await on.evaluate(() => document.fonts.ready);
    await on.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const idle = () =>
    chat.getByRole("button", { name: "Stop agent", exact: true }).waitFor({ state: "detached" });

  await page.goto(host.url);
  await chip.waitFor();
  assert.equal(await chip.getAttribute("aria-pressed"), "true");
  await input.fill("Now fix the search");
  await shot(page, "dark");
  await page.setViewportSize({ width: 640, height: 900 });
  await page.keyboard.press("Control+b");
  await shot(page, "narrow");
  await page.keyboard.press("Control+b");
  await page.setViewportSize({ width: 1450, height: 900 });
  await input.focus();
  await page.keyboard.press("Enter");
  await chat.getByText("Compacted the conversation.").waitFor();
  await chat.locator(".chat-user").getByText("Now fix the search").waitFor();
  await chat.locator(".answer").nth(2).waitFor();
  await idle();
  assert.deepEqual(prompts, ["/compact", "Now fix the search"]);
  assert.equal(await chip.count(), 0);
  await shot(page, "compacted");

  // The choice to keep everything belongs to the thread.
  await show(kept);
  await chip.click();
  assert.equal(await chip.getAttribute("aria-pressed"), "false");
  await chip.getByText("Keep").waitFor();
  await input.fill("Go on as it is");
  await page.keyboard.press("Enter");
  await chat.locator(".answer").nth(1).waitFor();
  await idle();
  assert.deepEqual(prompts.slice(2), ["Go on as it is"]);
  await page.close();

  // The offer comes by itself when the cache expires in an open thread.
  const later = await open("light");
  await later.clock.install();
  await later.goto(host.url);
  await later.locator(".threadbar, .sidebar").first().getByText(warm.title, { exact: true }).click();
  const offer = later.getByRole("button", { name: /^Compact 229K tokens/ });
  await later.getByText("I read it.").waitFor();
  assert.equal(await offer.count(), 0);
  await later.clock.fastForward(hour + 60_000);
  await offer.waitFor();
  await shot(later, "light");

  // The setting turns it off.
  await later.keyboard.press("Control+Comma");
  const settings = later.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Providers", exact: true }).click();
  await settings.getByText("Advanced", { exact: true }).click();
  await settings.getByRole("switch", { name: "Compact idle threads" }).click();
  await shot(later, "setting");
  await later.keyboard.press("Escape");
  await offer.waitFor({ state: "detached" });

  assert.deepEqual(errors, []);
  console.log("A stale Claude thread compacts first, unless the user keeps it.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
