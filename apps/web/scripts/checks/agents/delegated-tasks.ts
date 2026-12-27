// Run after build:web. The app closes while a thread waits for two delegated tasks, one of which is
// done. After the restart the other one goes on and the thread gets both results, once. Then a
// thread that is not in Full access hands a task to an agent the user added, which asks first.
// The agents are scripted, so no CLI and no model is asked.
import { chromium, type Browser } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { scriptedAgent } from "@w-code/testing/agentFixture";
import type { AccountEntry } from "@w-code/agents/accounts";
import { tip } from "@w-code/testing/ui";
import { startHost, type HostOptions } from "@w-code/server";
import { runAgent } from "@w-code/agents";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { CONTINUE_PROMPT } from "@w-code/contracts/transcript";
import { repoPath } from "@w-code/testing/repo";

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
const added = await fakeProgram(join(project.profile, "tools"), "opencode", "acp", "account");
const run: HostOptions["run"] = (input, emit) =>
  input.provider === "acp"
    ? runAgent(input, emit, { command: [added], args: ["acp"], env: {}, secrets: [] })
    : agent.run(
        input.prompt === CONTINUE_PROMPT
          ? { ...input, prompt: "HOLD tests\nSAY All 40 tests pass." }
          : input,
        emit,
      );
const open = () => startHost({ ...project, assets: repoPath("dist"), run });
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
  const report = chat.locator("article").filter({ hasText: "The delegated tasks are done." });
  // One line until it is opened, like every message from another thread.
  await report.locator(".chat-from-text").click();
  assert.match(
    await report.innerText(),
    /Read the search code\s+Tags are matched too\.\s+Run the tests\s+All 40 tests pass\./,
  );
  await rows("Improve project search").locator('[data-status="Working"]').waitFor({ state: "detached" });
  await capture("reported");
  await rows("Run the tests").locator(".tb-open").click();
  await chat.getByText("All 40 tests pass.", { exact: true }).waitFor();
  assert.equal(await chat.getByText("All 40 tests pass.").count(), 1);
  await capture("task");

  // Another restart finds nothing left to hand over.
  const turns = agent.inputs.length;
  await host.close();
  host = open();
  await page.goto(host.url);
  await rows("Improve project search").locator(".tb-open").click();
  await report.waitFor();
  assert.equal(await report.count(), 1);
  assert.equal(agent.inputs.length, turns);

  // An agent nothing can hold to a mode gets a task only after a yes.
  const accounts: AccountEntry[] = await page.evaluate(
    async ({ token, account }) => {
      const response = await fetch("/api/saveAccount", {
        method: "POST",
        headers: { authorization: "Bearer " + token },
        body: JSON.stringify([account]),
      });
      return response.json();
    },
    {
      token: new URL(host.url).hash.slice(1),
      account: {
        ...{ provider: "acp", name: "OpenCode", enabled: true, binary: added },
        ...{ args: ["acp"], env: [], home: "" },
      },
    },
  );
  const { id } = accounts.find((account) => account.name === "OpenCode")!;
  await page.reload();
  await rows("Refine dark mode").locator(".tb-open").click();
  await page.keyboard.press("Control+Shift+A");
  await page.getByRole("menuitemradio", { name: "Auto", exact: true }).click();
  await input.fill(
    `CALL delegate_task ${JSON.stringify({ title: "Second opinion", task: "Look at it", account: id })}`,
  );
  await tip(page, "Send message").click();
  const card = page.getByRole("group", { name: "Approval required" });
  await card.getByText("Second opinion").waitFor();
  assert.equal(await rows("Second opinion").count(), 0);
  await capture("asks");
  await card.getByRole("button", { name: "Approve" }).click();
  await rows("Second opinion").locator('[data-status="Done"]').waitFor();
  const opinion = chat.locator("article").filter({ hasText: "The delegated task is done." });
  await opinion.waitFor();
  assert.match((await opinion.textContent())!, /new with model large/);
  await rows("Refine dark mode").locator('[data-status="Working"]').waitFor({ state: "detached" });
  await capture("other-agent");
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
