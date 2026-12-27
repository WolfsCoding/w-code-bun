// Run after build:web. What a turn looks like while the agent works: thinking and tools share one
// line that nothing moves, light passes over it, and the reply comes in whole blocks that fade in.
// No provider is contacted. Screenshots go to the folder given, or artifacts/live-turn.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import type { RunInput, ToolStep } from "@w-code/agents";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/live-turn");
await mkdir(shots, { recursive: true });
const project = await fixture();
let release = () => {};
const gate = () => new Promise<void>((resolve) => (release = resolve));
const read = (id: string, path: string, status: ToolStep["status"] = "completed") =>
  ({ type: "tool", value: { id, name: "Read", detail: join(project.root, path), status } }) as const;
const run = (status: ToolStep["status"]) =>
  ({ type: "tool", value: { id: "run", name: "Bash", detail: "bun test", status } }) as const;
const changes = [{ path: "src/search.ts", kind: "update", added: 4, removed: 1 }];
const edit = (status: ToolStep["status"]) =>
  ({
    type: "tool",
    value: { id: "edit", name: "Edit", detail: "src/search.ts", status, changes },
  }) as const;
const thinks = { type: "status", value: "reasoning" } as const;
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async (_input: RunInput, emit) => {
    emit(thinks);
    await gate();
    emit(read("a", "src/search.ts", "running"));
    await gate();
    emit(read("a", "src/search.ts"));
    emit(read("b", "src/project.ts"));
    emit(run("running"));
    await gate();
    emit(run("completed"));
    await gate();
    emit(thinks);
    await gate();
    emit(edit("running"));
    emit(edit("completed"));
    await gate();
    emit({ type: "text", value: "Search now ig", startsMessage: true });
    await gate();
    emit({ type: "text", value: "nores case.\n\nIt works in tw" });
    await gate();
    emit({ type: "text", value: "o steps:\n\n- Trim the query\n- Match ta" });
    await gate();
    emit({ type: "text", value: "gs" });
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 } });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const providers = { codex: true, claude: true };
    await route.fulfill({ response, json: { ...(await response.json()), providers } });
  });
  await page.goto(host.url);
  const reply = page.locator(".chat-log article").last();
  const live = reply.locator(':is(.chat-thinking, [data-live="true"]) > .chat-label');
  const answer = reply.locator(".answer");
  const shot = (name: string) => page.screenshot({ path: join(shots, name + ".png") });
  const animated = () =>
    live.evaluate((label) =>
      label.getAnimations().map((it) => it instanceof CSSAnimation && it.animationName),
    );
  let line: { x: number; y: number } | undefined;
  /** The one live line says `label`, in the place where it was before. */
  async function says(label: string) {
    await live
      .getByText(label, { exact: true })
      .or(live.filter({ hasText: label }))
      .first()
      .waitFor();
    assert.equal(await live.textContent(), label);
    assert.deepEqual(await animated(), ["chat-live"]);
    const { x, y } = (await live.boundingBox())!;
    assert.deepEqual({ x, y }, line ?? { x, y }, label + " moved the line");
    line = { x, y };
    assert.equal(await reply.locator(".chat-changes").count(), 0);
  }

  await page.getByLabel("Message agent").fill("Make search ignore case");
  await page.getByLabel("Message agent").press("Enter");
  await says("Thinking");
  await shot("thinking");
  release();
  await says("Reading src/search.ts");
  release();
  await says("Running bun");
  await shot("tool");
  release();
  await says("Ran bun");
  release();
  await says("Thinking");
  release();
  await says("Edited src/search.ts");

  // Half a paragraph is not shown, and the line stays until the first whole one.
  release();
  await page.waitForTimeout(300);
  await says("Edited src/search.ts");
  assert.equal(await answer.count(), 0);
  release();
  await answer.waitFor();
  const opacity = () =>
    answer
      .locator("p")
      .first()
      .evaluate((p) => Number(getComputedStyle(p).opacity));
  assert((await opacity()) < 1, "A new block fades in");
  assert.equal(await answer.innerText(), "Search now ignores case.");
  assert.equal(await live.count(), 0);
  await reply.getByText("Ran 1 command, changed 1 file, and performed 2 other actions").waitFor();
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector("article:last-of-type .answer p")!).opacity === "1",
  );
  await shot("answer");

  // Coming back to the thread shows what is there at once.
  const open = (name: string) =>
    page.locator(".threadbar").getByRole("button", { name, exact: true }).click();
  await open("Refine dark mode");
  await answer.waitFor({ state: "detached" });
  await open("Improve project search");
  await answer.waitFor();
  assert.equal(await opacity(), 1);
  assert.equal(await answer.getAttribute("data-arriving"), null);

  release();
  await answer.getByText("Trim the query").waitFor();
  assert.equal(await answer.getByText("Match").count(), 0);
  // An agent that stops in the middle of a line still shows what it wrote.
  await answer.getByText("Match ta", { exact: true }).waitFor();
  release();
  await answer.getByText("Match tags").waitFor();
  await reply.getByText(/^Worked/).waitFor();
  assert.equal(await reply.getByText("1 file changed").count(), 0);
  assert.equal(await reply.getByRole("timer").count(), 0);
  await shot("done");

  // Without motion the line is only muted text.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByLabel("Message agent").fill("Again");
  await page.getByLabel("Message agent").press("Enter");
  await live.waitFor();
  assert.deepEqual(await animated(), []);
  assert.notEqual(await live.evaluate((label) => getComputedStyle(label).color), "rgba(0, 0, 0, 0)");
  assert.deepEqual(errors, []);
  console.log("A live turn stays calm. Screenshots: " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
