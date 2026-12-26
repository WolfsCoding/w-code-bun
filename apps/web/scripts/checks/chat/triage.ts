// Run after build:web. "Triage an Issue" opens a thread without a project that points an agent at the
// facts about this computer and the playbook. The agent is scripted, and nothing is cloned.
// Screenshots go to the folder given, or artifacts/triage.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import type { RunInput } from "@w-code/agents";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
import { draftOf } from "@w-code/testing/ui";

const shots = resolve(process.argv[2] ?? "artifacts/triage");
await mkdir(shots, { recursive: true });
const project = await fixture();
const runs: RunInput[] = [];
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  source: join(project.profile, "nowhere"),
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "text", value: "When did it start?" });
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme: "dark" });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  const input = page.getByLabel("Message agent");
  await input.waitFor();
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("triage");
  await page.getByRole("option", { name: /Triage an Issue/ }).click();
  await page.getByRole("heading", { name: "What went wrong?" }).waitFor();
  const draft = await draftOf(input);
  const [, file] = /^Read `(.+)` and follow it\. $/.exec(draft) ?? [];
  assert(file && existsSync(file), draft);
  assert(readFileSync(file, "utf8").includes(project.database));
  await page.screenshot({ path: join(shots, "draft.png"), animations: "disabled" });
  await page.setViewportSize({ width: 480, height: 800 });
  await page.screenshot({ path: join(shots, "narrow.png"), animations: "disabled" });
  await page.setViewportSize({ width: 1450, height: 900 });

  await input.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("Files do not load");
  await page.keyboard.press("Enter");
  await page.locator(".answer").filter({ hasText: "When did it start?" }).waitFor();
  assert.equal(runs.length, 1);
  assert(runs[0].prompt.includes(file) && runs[0].prompt.includes("Files do not load"));
  await page.screenshot({ path: join(shots, "sent.png"), animations: "disabled" });
  assert.deepEqual(errors, []);
  console.log("Triage opened with its playbook, and the agent got it. Screenshots are in " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
