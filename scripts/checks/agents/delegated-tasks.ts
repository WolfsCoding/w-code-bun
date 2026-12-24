// Run after build:web. The app closes while a thread waits for two delegated tasks, one of which is
// done. After the restart the other one goes on and the thread gets both results, once.
// The agent is scripted, so no CLI and no model is asked.
import { chromium, type Browser } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { fixture } from "../../fixtures/fixture";
import { scriptedAgent } from "../../fixtures/agentFixture";
import { tip } from "../../fixtures/ui";
import { startHost, type HostOptions } from "../../../packages/host";
import { CONTINUE_PROMPT } from "../../../packages/protocol/transcript";

const shots = resolve(process.argv[2] ?? "artifacts/delegated-tasks");
await mkdir(shots, { recursive: true });
const project = await fixture();
{
  using db = new Database(project.database);
  const row = db.query<{ root: string; data: string }, []>("SELECT * FROM projects").get()!;
  const state = JSON.parse(row.data);
  for (const thread of state.threads) thread.access = "full-access";
  db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(state), row.root]);
}
const agent = scriptedAgent();
const run: HostOptions["run"] = (input, emit) =>
  agent.run(
    input.prompt === CONTINUE_PROMPT
      ? { ...input, prompt: "HOLD tests\nSAY All 40 tests pass." }
      : input,
    emit,
  );
const open = () => startHost({ ...project, assets: resolve("dist"), run });
let host = open();
const errors: string[] = [];
let browser: Browser | undefined;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme: "dark" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const rows = (title: string) => page.locator(".threadbar [data-thread]").filter({ hasText: title });
  const chat = page.locator(".chat-log");
  const input = page.getByRole("textbox", { name: /message/i }).first();
  const capture = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });

  await input.fill(
    [
      'CALL delegate_task {"title":"Read the search code","task":"SAY Tags are matched too."}',
      'CALL delegate_task {"title":"Run the tests","task":"HOLD never"}',
      "SAY Two tasks are on their way.",
    ].join("\n"),
  );
  await tip(page, "Send message").click();
  await chat.getByText("Two tasks are on their way.", { exact: true }).waitFor();
  await rows("Read the search code").locator('[data-status="Done"]').waitFor();
  await rows("Run the tests").locator('[data-status="Working"]').waitFor();
  await capture("before");

  await host.close();
  host = open();
  await page.goto(host.url);
  await rows("Run the tests").locator('[data-status="Working"]').waitFor();
  await rows("Improve project search").locator(".tb-open").click();
  assert.equal(await chat.getByText("The delegated tasks are done.").count(), 0);
  await capture("restarted");
  agent.release("tests");
  const report = chat.getByText("The delegated tasks are done.");
  await report.waitFor();
  assert.match(
    (await report.textContent())!,
    /## Read the search code\s+Tags are matched too\.\s+## Run the tests\s+All 40 tests pass\./,
  );
  await rows("Improve project search").locator('[data-status="Working"]').waitFor({ state: "detached" });
  await capture("reported");
  await rows("Run the tests").locator(".tb-open").click();
  await chat.getByText("All 40 tests pass.", { exact: true }).waitFor();
  assert.equal(await chat.getByText("All 40 tests pass.").count(), 1);
  await capture("task");

  // Another restart finds nothing left to hand over.
  const turns = agent.inputs.length;
  await rows("Improve project search").locator(".tb-open").click();
  await host.close();
  host = open();
  await page.goto(host.url);
  await report.waitFor();
  assert.equal(await report.count(), 1);
  assert.equal(agent.inputs.length, turns);
  assert.deepEqual(errors, []);
  console.log("Delegated tasks verified. Screenshots in " + shots);
} catch (error) {
  await browser
    ?.contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  console.log(agent.answers.slice(-4), errors);
  throw error;
} finally {
  await browser?.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
    () => {},
  );
}
