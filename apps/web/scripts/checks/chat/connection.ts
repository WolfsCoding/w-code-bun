// Run after build:web. The connection to the host drops while agents work: turns go on and are
// caught up with, nothing is sent twice, and a notice says so. The agent is scripted. Screenshots
// go to the folder given, or artifacts/connection.
import { chromium, type WebSocket } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { cable } from "@w-code/testing/cable";
import { fixture } from "@w-code/testing/fixture";
import { draftOf } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/connection");
await mkdir(shots, { recursive: true });
const project = await fixture();
const runs: RunInput[] = [];
const steps = new Map<string, () => void>();
/** The scripted agent waits here until the check says go. */
const step = (name: string) => new Promise<void>((go) => steps.set(name, go));
const go = (name: string) => steps.get(name)!();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    runs.push(input);
    const asked = input.prompt.split("\n").at(-1)!;
    emit({ type: "session", value: "session" });
    emit({ type: "status", value: "running" });
    emit({ type: "text", value: "First part. " });
    if (asked === "Ask me") {
      const answer = await input.ask?.({ id: "r", name: "Bash", detail: "bun test" });
      emit({ type: "text", value: answer?.allow ? "Allowed. " : "Declined. " });
    } else if (asked !== "Quick") {
      await step("second");
      emit({ type: "text", value: "Second part. " });
      await step("third");
    }
    emit({ type: "text", value: "Last part." });
  },
});
const line = cable(host.url);
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(line.url);
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const notice = chat.locator(".chat-connection");
  const button = (name: string) => chat.getByRole("button", { name, exact: true });
  const answer = (text: string) => chat.locator(".answer").filter({ hasText: text });
  const idle = () => button("Stop agent").waitFor({ state: "detached" });
  const failures = () => chat.getByText(/failed|Lost the connection|closed/i).count();
  async function send(text: string) {
    await input.fill(text);
    await input.press("Enter");
  }
  async function shot(name: string) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  let calls: WebSocket;
  page.on("websocket", (socket) => {
    if (socket.url().includes("/api/calls")) calls = socket;
  });
  async function cut() {
    const lost = calls.waitForEvent("close");
    line.cut();
    await lost;
  }
  /** Lets this much time pass, until the page has tried to reach the host in vain. */
  async function tryAgain(ms: number) {
    const attempt = page.waitForEvent("websocket", (socket) => socket.url().includes("/api/live"));
    await page.clock.runFor(ms);
    const socket = await attempt;
    // Waiting for the event would fail, as the socket reports an error before it closes.
    if (!socket.isClosed()) await new Promise((closed) => socket.once("close", closed));
  }

  // A turn that writes and ends while the page is away.
  await send("Work on it");
  await answer("First part.").waitFor();
  await cut();
  assert.equal(await notice.count(), 0);
  go("second");
  await page.clock.runFor(2100);
  await notice.getByText("W Code is reconnecting").waitFor();
  await button("Stop agent").waitFor();
  assert.equal(await failures(), 0);
  await input.fill("Typed while it was gone");
  await shot("reconnecting");
  // It gives up saying "reconnecting" in time, and still tries.
  for (let tries = 0; tries < 4; tries++) await tryAgain(15_000);
  await notice.getByText("W Code is offline").waitFor();
  await shot("offline");
  line.join();
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/persist") && r.ok());
  await button("Reconnect").click();
  await notice.waitFor({ state: "detached" });
  await answer("First part. Second part.").waitFor();
  await page.clock.runFor(500);
  await saved;
  go("third");
  await answer("First part. Second part. Last part.").waitFor();
  await idle();
  assert.equal(await failures(), 0);
  assert.equal(runs.length, 1);
  await page.reload();
  await answer("First part. Second part. Last part.").waitFor();
  assert.equal(await draftOf(input), "Typed while it was gone");

  // It ended while the page was away, which comes back by itself.
  await send("Again");
  await answer("First part.").nth(1).waitFor();
  go("second");
  await answer("Second part.").nth(1).waitFor();
  await cut();
  go("third");
  line.join();
  await page.clock.runFor(1500);
  await answer("Last part.").nth(1).waitFor();
  await idle();
  assert.equal(await notice.count(), 0);
  assert.equal(await failures(), 0);
  assert.equal(runs.length, 2);

  // A message sent while the host is away arrives once.
  await cut();
  await send("Quick");
  await tryAgain(2100);
  await button("Stop agent").waitFor();
  assert.equal(runs.length, 2);
  line.join();
  await button("Retry now").click();
  await answer("Last part.").nth(2).waitFor();
  await idle();
  assert.equal(runs.length, 3);
  assert.equal(await chat.getByText("Quick", { exact: true }).count(), 1);
  assert.equal(await failures(), 0);

  // A question asked before the drop can still be answered, once.
  await send("Ask me");
  await button("Approve").waitFor();
  await cut();
  line.join();
  await page.clock.runFor(1500);
  await page.waitForFunction(() => !document.querySelector(".chat-connection"));
  assert.equal(await button("Approve").count(), 1);
  await button("Approve").click();
  await answer("Allowed. Last part.").waitFor();
  await idle();
  assert.equal(runs.length, 4);

  // A connection that died without a word is found out, and the turn goes on over a new one.
  await send("Once more");
  await answer("First part.").nth(4).waitFor();
  line.silence();
  const again = page.waitForEvent("websocket", (socket) => socket.url().includes("/api/live"));
  for (let beat = 0; beat < 2; beat++) await page.clock.runFor(15_000);
  await page.clock.runFor(1500);
  await again;
  go("second");
  await answer("Second part.").nth(2).waitFor();
  go("third");
  await answer("First part. Second part. Last part.").nth(2).waitFor();
  await idle();
  assert.equal(runs.length, 5);

  assert.deepEqual(errors, []);
  console.log("Turns went on through a lost connection. Nothing failed, and nothing was sent twice.");
} finally {
  await browser.close();
  line.stop();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
