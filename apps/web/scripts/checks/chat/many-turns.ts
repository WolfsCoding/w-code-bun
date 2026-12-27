// Run after build:web. Active and queued turns have more subscribers across two windows
// than the six requests a browser keeps open to a host. The agent is scripted.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
await Bun.write(join(project.root, "notes/today.md"), "# Today\n");
const large = "All of it. ".repeat(300_000);
const stopped: string[] = [];
const host = startHost({
  database: project.database,
  parallelTurns: 4,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    const asked = input.prompt.split("\n").at(-1)!;
    emit({ type: "text", value: "At work. " });
    if (asked === "Write a lot") return emit({ type: "text", value: large });
    if (asked !== "Quick")
      await new Promise<void>((end) => input.signal.addEventListener("abort", () => end()));
    if (input.signal.aborted) stopped.push(asked);
    input.signal.throwIfAborted();
    emit({ type: "text", value: "Done." });
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const context = await browser.newContext({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const stop = chat.getByRole("button", { name: "Stop agent", exact: true });
  const answer = (text: string) => chat.locator(".answer").filter({ hasText: text });
  const open = (title: string) => page.locator(".threadbar").getByText(title, { exact: true }).click();
  async function send(text: string) {
    await input.fill(text);
    await input.press("Enter");
  }
  const threads = [
    "Improve project search",
    "Add keyboard shortcuts",
    "Build the activity feed",
    "Refine dark mode",
    "Organize project tags",
  ];
  for (const title of threads.slice(0, 4)) {
    await open(title);
    await send("Work on " + title);
    await answer("At work.").waitFor();
  }
  await open(threads[4]);
  const queued = chat.locator(".chat-status").filter({ hasText: /^Queued$/ });
  await send("Cancel before starting");
  await queued.waitFor();
  await stop.click();
  await stop.waitFor({ state: "detached" });
  assert.deepEqual(stopped, []);
  await send("Work on " + threads[4]);
  await queued.waitFor();
  // Another window follows all five turns too.
  const second = await context.newPage();
  second.setDefaultTimeout(6000);
  await second.goto(host.url);
  await second.locator(".threadbar").getByText(threads[1], { exact: true }).click();
  await second.locator(".agent-chat .answer").filter({ hasText: "At work." }).waitFor();

  await page.reload();
  await open(threads[4]);
  await queued.waitFor();
  await open(threads[0]);
  await answer("At work.").waitFor();
  await page.keyboard.press("Control+Shift+E");
  const explorer = page.locator(".explorer");
  await explorer.getByText("notes", { exact: true }).click();
  await explorer.getByText("today.md", { exact: true }).click();
  await page.locator(".we-group").getByText("Today").first().waitFor();

  await open(threads[0]);
  await stop.click();
  await stop.waitFor({ state: "detached" });
  assert.deepEqual(stopped, ["Work on " + threads[0]]);
  await open(threads[4]);
  await answer("At work.").waitFor();
  await queued.waitFor({ state: "detached" });
  await stop.click();
  await stop.waitFor({ state: "detached" });
  await open(threads[0]);
  await send("Quick");
  await answer("At work. Done.").waitFor();
  await send("Write a lot");
  await stop.waitFor({ state: "detached" });
  await answer("All of it.").waitFor();
  assert.deepEqual(errors, []);
  console.log("Active and queued threads allow files, Stop and new messages.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
