// Run after build:web. An agent uses W Code itself in the running workbench: it starts a thread and
// writes to it, opens and links issues, opens a pull request, and adds and renames projects.
// The agent is scripted, pushes go to a local bare repository and gh is a stand-in.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { scriptedAgent } from "@w-code/testing/agentFixture";
import { tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/agent-tools");
await mkdir(shots, { recursive: true });
const project = await fixture();
const { root, profile, database } = project;
const comet = join(profile, "comet");
await mkdir(comet);
await Bun.write(join(comet, "README.md"), "# Comet\n");
{
  using db = new Database(database);
  const row = db.query<{ root: string; data: string }, []>("SELECT * FROM projects").get()!;
  const state = JSON.parse(row.data);
  for (const thread of state.threads) thread.access = "full-access";
  db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(state), row.root]);
}

const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
function git(cwd: string, ...args: string[]) {
  const proc = Bun.spawnSync(["git", ...args], { cwd, env });
  if (proc.exitCode) throw Error(proc.stderr.toString());
  return proc.stdout.toString().trim();
}
const origin = join(profile, "origin.git").replaceAll("\\", "/");
git(profile, "init", "--bare", "-b", "main", origin);
git(root, "init", "-b", "main");
for (const [key, value] of Object.entries({
  "user.name": "Example",
  "user.email": "example@example.invalid",
  "commit.gpgSign": "false",
  "core.hooksPath": "/dev/null",
  "core.autocrlf": "false",
  ["url." + origin + ".pushInsteadOf"]: "https://github.com/northstar/orbit.git",
}))
  git(root, "config", key, value);
git(root, "remote", "add", "origin", "https://github.com/northstar/orbit.git");
git(root, "add", ".");
git(root, "commit", "-m", "Start the project");
git(root, "push", "--quiet", "origin", "main");
git(root, "switch", "--quiet", "-c", "tags");
await Bun.write(join(root, "src/tags.ts"), "export type Tag = string;\n");
git(root, "add", ".");
git(root, "commit", "-m", "Add tags");

const bin = join(profile, "bin");
const posted = join(profile, "posted.jsonl");
await Bun.write(
  join(bin, "gh.ts"),
  `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const method = args[args.indexOf("--method") + 1];
const target = args.find((arg) => arg.startsWith("repos/")) ?? "";
const say = (data: unknown) => console.log(JSON.stringify(data));
if (args.includes("graphql")) {
  const { variables: { number } } = await Bun.stdin.json();
  const none = { nodes: [], totalCount: 0, pageInfo: {} };
  const issue = number !== 148 ? null : {
    number, title: "Focus gets lost", url: "https://github.com/northstar/orbit/issues/148",
    state: "OPEN", body: "", repository: { nameWithOwner: "northstar/orbit" }, author: null,
    labels: none, assignees: none, comments: none, reactionGroups: [],
    closedByPullRequestsReferences: none, timelineItems: none,
  };
  say({ data: { repository: { issue } } });
} else if (method === "POST" || method === "PATCH") {
  const body = await Bun.stdin.json();
  appendFileSync(${JSON.stringify(posted)}, JSON.stringify({ method, target, body }) + "\\n");
  if (target.endsWith("/pulls")) say({ number: 285, title: body.title, draft: body.draft });
  else say({ number: 41, title: body.title, state: body.state ?? "open",
    html_url: "https://github.com/northstar/orbit/issues/41" });
} else if (target === "repos/northstar/orbit") say({ default_branch: "main" });
else if (target.startsWith("repos/northstar/orbit/pulls?")) say([]);
else { console.error("HTTP 404"); process.exit(1); }
`,
);
const compiled = Bun.spawnSync([
  ...[process.execPath, "build", "--compile", join(bin, "gh.ts")],
  ...["--outfile", join(bin, "gh")],
]);
assert.equal(compiled.exitCode, 0, compiled.stderr.toString());
process.env.PATH = bin + delimiter + process.env.PATH;
const gh = Bun.which("gh", { PATH: process.env.PATH });
assert.equal(gh && dirname(resolve(gh)), resolve(bin), "The stand-in for gh is not in use.");
const writes = async () =>
  (await Bun.file(posted).text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

const agent = scriptedAgent();
let host = startHost({ ...project, assets: repoPath("dist"), run: agent.run });
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme: "dark" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const rows = (title: string) => page.locator(".threadbar [data-thread]").filter({ hasText: title });
  const chat = page.locator(".chat-log");
  const input = page.getByRole("textbox", { name: /message/i }).first();
  async function send(...lines: string[]) {
    await input.fill(lines.join("\n"));
    await tip(page, "Send message").click();
  }
  const capture = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });

  // A thread the agent starts appears by itself, works, and keeps its answer.
  await send(
    'CALL start_thread {"title":"Write the release notes","prompt":"HOLD notes\\nSAY The notes are in NOTES.md."}',
    "SAY I started a thread for the notes.",
  );
  await chat.getByText("I started a thread for the notes.").waitFor();
  const notes = rows("Write the release notes");
  await notes.locator('[data-status="Working"], [data-status="Setting up"]').waitFor();
  await notes.getByLabel("Started by an agent").waitFor();
  await capture("started");
  agent.release("notes");
  await notes.locator('[data-status="Done"]').waitFor();

  // A message to it starts a turn, which shows who sent it.
  await send(
    'CALL list_threads {"search":"release notes"}',
    'CALL send_message {"thread":"$last","message":"SAY Shortened."}',
  );
  await notes.locator(".tb-open").click();
  await chat.getByText("Shortened.", { exact: true }).waitFor();
  await chat.getByText("The notes are in NOTES.md.", { exact: true }).waitFor();
  assert.equal(await chat.getByRole("button", { name: "Improve project search" }).count(), 2);
  await capture("message");

  // Its name opens the thread it is from.
  await chat.getByRole("button", { name: "Improve project search" }).last().click();

  // In Supervised the user is asked in the thread, and only then is anything sent to GitHub.
  await page.keyboard.press("Control+Shift+A");
  await page.getByRole("menuitemradio", { name: "Supervised" }).click();
  await send('CALL create_issue {"title":"Search ignores accents","body":"Found while testing."}');
  const card = page.getByRole("group", { name: "Approval required" });
  await card.getByText("Search ignores accents").waitFor();
  assert.equal(await Bun.file(posted).exists(), false);
  await capture("approval");
  await card.getByRole("button", { name: "Decline" }).click();
  await card.waitFor({ state: "detached" });
  await rows("Improve project search").locator('[data-status="Working"]').waitFor({ state: "detached" });
  assert.equal(agent.answers.at(-1)!.text, "The user declined this.");
  await send('CALL create_issue {"title":"Search ignores accents","body":"Found while testing."}');
  await card.getByRole("button", { name: "Approve" }).click();
  await card.waitFor({ state: "detached" });
  await send(
    'CALL create_pull_request {"title":"Add tags","body":"Tags are plain strings."}',
    "SAY The pull request is open.",
  );
  await card.getByRole("button", { name: "Approve" }).click();
  await chat.getByText("The pull request is open.", { exact: true }).waitFor();
  assert.deepEqual(
    (await writes()).map(({ method, target }) => method + " " + target),
    ["POST repos/northstar/orbit/issues", "POST repos/northstar/orbit/pulls"],
  );
  assert.equal(git(origin, "rev-parse", "tags"), git(root, "rev-parse", "HEAD"));
  await rows("Improve project search").getByText("#285").waitFor();
  await capture("linked");

  // Linking an issue sends nothing to GitHub, so Auto does not ask. The link shows on the thread.
  await page.keyboard.press("Control+Shift+A");
  await page.getByRole("menuitemradio", { name: "Auto", exact: true }).click();
  await send(
    'CALL link_issues {"issues":["#148","149"]}',
    'CALL unlink_issues {"issues":["41"]}',
    "SAY Linked.",
  );
  await chat.getByText("Linked.", { exact: true }).waitFor();
  assert.equal(JSON.parse(agent.answers.at(-2)!.text).failed[0].issue, "149");
  await page.locator(".threadbar").getByText("#148").waitFor();
  await tip(page, "Thread actions").click();
  await page.getByText("Issue #148: Focus gets lost").waitFor();
  assert.equal(await page.getByText("Issue #41").count(), 0);
  await capture("issues");
  await page.keyboard.press("Escape");
  assert.equal((await writes()).length, 2);

  await send("CALL read_mcp_servers {}", "CALL read_settings {}", "SAY Read.");
  await chat.getByText("Read.", { exact: true }).waitFor();
  assert.deepEqual(JSON.parse(agent.answers.at(-2)!.text), { servers: [] });
  assert.equal(JSON.parse(agent.answers.at(-1)!.text).commitStyle, "repository");

  // Projects: the list follows without a reload.
  await rows("Refine dark mode").locator(".tb-open").click();
  await send(
    `CALL add_project ${JSON.stringify({ folder: comet })}`,
    'CALL update_project {"project":"$last","name":"Comet launch"}',
    'CALL start_thread {"project":"$last","title":"Plan the launch","prompt":"SAY Planned."}',
  );
  await rows("Plan the launch").getByText("Comet launch").waitFor();
  await capture("projects");
  assert.deepEqual(
    agent.answers.filter((answer) => answer.isError).map((answer) => answer.text),
    ["The user declined this."],
  );

  // Everything is still there after a restart, and nothing twice.
  await page.waitForTimeout(400);
  await host.close();
  host = startHost({ ...project, assets: repoPath("dist"), run: agent.run });
  await page.goto(host.url);
  await rows("Plan the launch").waitFor();
  assert.equal(await notes.count(), 1);
  await notes.locator(".tb-open").click();
  assert.equal(await chat.getByText("Shortened.", { exact: true }).count(), 1);
  assert.equal(await chat.getByRole("button", { name: "Improve project search" }).count(), 2);
  assert.deepEqual(errors, []);
  console.log("Agent tools verified. Screenshots in " + shots);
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
