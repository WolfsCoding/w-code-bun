import { strict as assert } from "node:assert";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { agentConfigs } from "@w-code/server/agents/agentConfigs";
import type { RunInput } from "@w-code/agents";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Writes, changes and removes skills in Settings, adds made-up ones of the
// agents, and checks which folder the next run is given.
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const home = join(project.profile, "home");
const skill = (path: string, name: string, description: string) =>
  Bun.write(
    join(home, path, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\nSteps\n`,
  );
await skill(".claude/skills/review", "review", "Reads the diff before a commit");
await Bun.write(join(home, ".claude/skills/review/list.md"), "More");
await skill(".agents/skills/review", "review", "Reads the diff before a commit");
await skill(".codex/skills/notes", "notes", "Writes the changelog");
await skill(".claude/skills/ship", "ship", "Opens a pull request. ".repeat(20));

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
  const row = (name: string) => settings.locator("#pref-skill-" + name);
  const dialog = (name: string) => page.getByRole("dialog", { name, exact: true });
  const open = async () => {
    await page.keyboard.press("Control+,");
    await button("Tools").click();
    await button("New skill…").scrollIntoViewIfNeeded();
  };
  await page.goto(host.url);
  await tip(page, "Settings").waitFor();
  await open();
  await settings.getByText("No skills", { exact: true }).waitFor();
  await capture("empty");

  // A new skill, with its text in the code editor. What is wrong shows next to its field.
  await button("New skill…").click();
  const create = dialog("New skill");
  const add = create.getByRole("button", { name: "Add skill", exact: true });
  await add.click();
  await create.getByText("Use up to 64 lowercase letters").waitFor();
  await create.getByLabel("Name", { exact: true }).fill("Release Notes");
  assert.equal(await create.getByLabel("Name", { exact: true }).inputValue(), "release-notes");
  await add.click();
  await create.getByText("Say when agents should use this skill.").waitFor();
  await create.getByLabel("When to use it").fill("Use this when I ask for a changelog.");
  const editor = create.getByRole("textbox", { name: /^Code editor/ });
  await create.locator(".we-heading, .we-keyword, .we-tag, .we-type").first().waitFor();
  await capture("new");
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("# Changelog\n\n- Read the **commits**");

  // Other files, written here or taken from the computer. Escape only leaves the name.
  const newFile = create.getByRole("button", { name: "New file", exact: true });
  const fileName = create.getByLabel("File name", { exact: true });
  const files = create.locator(".skill-files li");
  await newFile.click();
  await fileName.press("Escape");
  await fileName.waitFor({ state: "detached" });
  await newFile.click();
  await fileName.fill("../out.sh");
  await fileName.press("Enter");
  await create.getByText("Enter a name such as scripts/check.sh.").waitFor();
  await fileName.fill("scripts/log.sh");
  await fileName.press("Enter");
  await fileName.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
  await page.keyboard.type("git log --oneline");
  const upload = create.getByLabel("Upload files");
  await upload.setInputFiles([
    { name: "logo.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 0, 255]) },
    { name: "style.md", mimeType: "text/markdown", buffer: Buffer.from("Short") },
  ]);
  await create.getByText("This file can't be edited here.").waitFor();
  await upload.setInputFiles([
    { name: "Style.md", mimeType: "text/markdown", buffer: Buffer.from("x") },
  ]);
  await create.getByText("Style.md: There is already a file with this name.").waitFor();
  assert.deepEqual(await files.allInnerTexts(), ["SKILL.md", "logo.png", "scripts/log.sh", "style.md"]);
  await capture("file-problem");
  await create.getByRole("button", { name: "scripts/log.sh", exact: true }).click();
  assert.equal(await editor.inputValue(), "git log --oneline");
  await create.getByRole("button", { name: "Slash command only" }).click();
  await capture("files");
  await create.getByRole("button", { name: "SKILL.md", exact: true }).click();
  assert.equal(await editor.inputValue(), "# Changelog\n\n- Read the **commits**");

  // Closing asks before it throws a change away.
  await page.keyboard.press("Escape");
  const discard = page.getByRole("alertdialog", { name: "Discard your changes?" });
  await discard.getByRole("button", { name: "Keep editing" }).click();
  await discard.waitFor({ state: "detached" });
  await add.click();
  await create.waitFor({ state: "detached" });
  await row("release-notes").getByText("Use this when I ask for a changelog.").waitFor();
  const own = join(project.profile, "skills/skills");
  const file = (name: string) => Bun.file(join(own, name, "SKILL.md")).text();
  assert.match(
    await file("release-notes"),
    /name: release-notes\n[^]*disable-model-invocation: true\n---\n\n# Changelog\n/,
  );
  const inNotes = (path: string) => Bun.file(join(own, "release-notes", path));
  assert.equal(await inNotes("scripts/log.sh").text(), "git log --oneline");
  assert.deepEqual([...(await inNotes("logo.png").bytes())], [137, 80, 0, 255]);
  assert.match(await inNotes("agents/openai.yaml").text(), /allow_implicit_invocation: false/);

  // The skills of the agents. One that both have is offered once, and adding copies its folder.
  assert.equal(await settings.locator("#pref-found-skill-review").count(), 1);
  assert.equal(await settings.locator("#pref-found-skill-review .provider").count(), 2);
  await capture("found");
  await button("Add review").click();
  await row("review").waitFor();
  assert.deepEqual((await readdir(join(own, "review"))).sort(), ["SKILL.md", "list.md"]);
  await button("Add all").click();
  await row("ship").waitFor();
  await row("notes").waitFor();
  assert.equal(await settings.getByRole("button", { name: /^Add (review|ship|notes|all)$/ }).count(), 0);
  await capture("added");

  // Editing, with Ctrl+S from the code editor, and a rename.
  await button("Edit review").click();
  const edit = dialog("Edit skill");
  await edit.getByRole("button", { name: "list.md", exact: true }).click();
  assert.equal(await edit.getByRole("textbox", { name: /^Code editor/ }).inputValue(), "More");
  await edit.getByRole("button", { name: "SKILL.md", exact: true }).click();
  await edit.getByLabel("Name", { exact: true }).fill("ship");
  await edit.getByRole("button", { name: "Save skill" }).click();
  await edit.getByText("There is already a skill with this name.").waitFor();
  await edit.getByLabel("Name", { exact: true }).fill("check");
  await editor
    .or(edit.getByRole("textbox", { name: /^Code editor/ }))
    .last()
    .click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("Then stop.");
  await page.keyboard.press("Control+s");
  await edit.waitFor({ state: "detached" });
  await row("check").waitFor();
  assert.match(await file("check"), /name: check\n[^]*Steps\nThen stop\.\n$/);
  assert.deepEqual((await readdir(join(own, "check"))).sort(), ["SKILL.md", "list.md"]);

  // Removed, it is gone for the agents, and theirs is untouched.
  await button("Remove check").click();
  await page.getByRole("button", { name: "Remove skill" }).click();
  await row("check").waitFor({ state: "detached" });
  await button("Add review").waitFor();
  assert.deepEqual((await readdir(own)).sort(), ["notes", "release-notes", "ship"]);
  assert.match(
    await Bun.file(join(home, ".claude/skills/review/SKILL.md")).text(),
    /^---\nname: review\n/,
  );
  await page.evaluate(async () => {
    await fetch("/api/preferences", {
      method: "POST",
      headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
      body: JSON.stringify(["device", { mode: "light" }]),
    });
    window.dispatchEvent(new Event("focus"));
  });
  await page.locator('.workbench[data-theme="light"]').first().waitFor();
  await capture("light");
  await button("Edit release-notes").click();
  await edit.waitFor();
  await capture("edit-light");
  await page.setViewportSize({ width: 540, height: 800 });
  await capture("edit-narrow");
  await page.keyboard.press("Escape");
  await edit.waitFor({ state: "detached" });
  await capture("narrow");
  // It comes back as saved, and what is taken out goes from the disk.
  await button("Edit release-notes").click();
  const manual = edit.getByRole("button", { name: "Slash command only", pressed: true });
  await manual.waitFor();
  await edit.getByRole("button", { name: "Agents and slash command" }).click();
  await edit.getByRole("button", { name: "scripts/log.sh", exact: true }).hover();
  await edit.getByRole("button", { name: "Remove scripts/log.sh" }).click();
  await edit.getByRole("button", { name: "Save skill" }).click();
  await edit.waitFor({ state: "detached" });
  assert.deepEqual((await readdir(join(own, "release-notes"))).sort(), [
    "SKILL.md",
    "logo.png",
    "style.md",
  ]);
  assert.doesNotMatch(await file("release-notes"), /disable-model-invocation/);
  await page.setViewportSize({ width: 1550, height: 900 });

  // Every run is given the folder.
  await button("Close").click();
  await page.getByLabel("Message agent").fill("Go");
  await tip(page, "Send message").click();
  await page.locator(".agent-chat").getByText("Done 1", { exact: true }).waitFor();
  const given = runs[0].skills!;
  assert.deepEqual((await readdir(join(given, "skills"))).sort(), ["notes", "release-notes", "ship"]);
  const plugin = await Bun.file(join(given, ".claude-plugin/plugin.json")).json();
  assert.equal(plugin.name, "w-code");
  assert.deepEqual(errors, []);
  console.log("PASS writing skills, and adding the ones the agents have");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
