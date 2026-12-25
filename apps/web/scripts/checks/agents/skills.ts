import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { agentConfigs } from "@w-code/server/agents/agentConfigs";
import type { RunInput } from "@w-code/agents";
import { fixture } from "@w-code/testing/fixture";
import { choose, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Hides made-up skills in Settings and checks what the next runs are given.
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const home = join(project.profile, "home");
const skill = (path: string, name: string, description: string) =>
  Bun.write(join(path, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\nSteps\n`);
await skill(join(project.root, ".claude/skills/review"), "review", "Reads the diff before a commit");
await skill(join(project.root, ".agents/skills/review"), "review", "Reads the diff before a commit");
await skill(join(project.root, ".agents/skills/notes"), "Release notes", "Writes the changelog");
await skill(join(home, ".claude/skills/ship"), "ship", "Opens a pull request. ".repeat(20));

const runs: RunInput[] = [];
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  agentConfigs: agentConfigs({}, home),
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "text", value: "Done " + runs.length });
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1550, height: 900 },
    colorScheme: "dark",
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const providers = { codex: true, claude: true };
    await route.fulfill({ response, json: { ...(await response.json()), providers } });
  });
  const capture = async (name: string) => {
    if (!shots) return;
    await page.mouse.move(0, 0);
    await page.evaluate(() => Promise.all(document.getAnimations().map((item) => item.finished)));
    await page.screenshot({ path: join(shots, name + ".png") });
  };
  const settings = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => settings.getByRole("button", { name, exact: true });
  const use = (name: string) => settings.getByRole("switch", { name: "Use " + name, exact: true });
  const open = async () => {
    await page.keyboard.press("Control+,");
    await button("Skills").click();
    await use("review").waitFor();
  };
  const box = page.getByLabel("Message agent");
  const given = async () => {
    const answer = "Done " + (runs.length + 1);
    await box.fill("Go");
    await tip(page, "Send message").click();
    await page.locator(".agent-chat").getByText(answer, { exact: true }).waitFor();
    return runs.at(-1)!.mcp!.disabledSkills;
  };
  await page.goto(host.url);
  await tip(page, "Settings").waitFor();
  assert.deepEqual(await given(), []);
  await box.fill("$");
  await page
    .getByRole("option", { name: /review/ })
    .first()
    .waitFor();
  await box.fill("");

  // One row for the skill both agents have. Hiding goes by every name a skill has.
  await open();
  assert.equal(await use("review").count(), 1);
  await use("review").click();
  await use("Release notes").click();
  const name = settings.getByRole("textbox", { name: "Name of a skill to hide" });
  await name.fill("tools:deploy");
  await name.press("Enter");
  await button("Show tools:deploy again").waitFor();
  await capture("hidden");
  await button("Close").click();
  assert.deepEqual(await given(), ["review", "Release notes", "notes", "tools:deploy"]);
  await box.fill("$");
  await page.waitForFunction(() => !document.querySelector('[role="option"]'));
  await box.fill("");

  // A project can have its own list, and go back to the one for all projects.
  await open();
  await button("Show tools:deploy again").click();
  await choose(settings.getByRole("combobox", { name: "Project scope" }), project.root);
  await use("review").click();
  await capture("project");
  await button("Close").click();
  assert.deepEqual(await given(), ["Release notes", "notes"]);
  await open();
  await choose(settings.getByRole("combobox", { name: "Project scope" }), project.root);
  await button("Reset Hide a skill").click();
  await settings.locator('[aria-label="Use review"][aria-checked="false"]').waitFor();
  await button("Close").click();
  assert.deepEqual(await given(), ["review", "Release notes", "notes"]);
  assert.deepEqual(errors, []);
  console.log("PASS hiding single skills from the agents");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
