// Run after build:web. The `w-code thread` command starts, answers and sets up threads while the
// workbench shows the same project. The agent is scripted, so no CLI and no model is asked.
import { chromium, type Browser } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { scriptedAgent } from "@w-code/testing/agentFixture";
import { startHost, type HostOptions } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/thread-cli");
await mkdir(shots, { recursive: true });
const project = await fixture();
const git = async (...args: string[]) => {
  const child = Bun.spawn(["git", "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
    cwd: project.root,
    stdout: "ignore",
    stderr: "inherit",
    windowsHide: true,
  });
  assert.equal(await child.exited, 0);
};
await git("init", "-q", "-b", "main");
await git("add", "-A");
await git("commit", "-qm", "First");

const agent = scriptedAgent();
const run: HostOptions["run"] = async (input, emit) => {
  if (!input.prompt.endsWith("ASK")) return agent.run(input, emit);
  const questions = [{ question: "Which color?", options: [{ label: "Red" }, { label: "Blue" }] }];
  const { answers } = await input.ask!({ id: "color", name: "Question", detail: "", questions });
  emit({ type: "text", value: "It is " + answers!["Which color?"] + ".", startsMessage: true });
};
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run,
  remote: {
    profile: project.profile,
    bind: { lan: "127.0.0.1", port: 0 },
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  },
});
async function thread(...args: string[]) {
  const child = Bun.spawn(
    [
      process.execPath,
      repoPath("apps/server/src/cli/main.ts"),
      "thread",
      ...args,
      "--profile",
      project.profile,
    ],
    { cwd: project.root, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const [out, error] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code: await child.exited, out: out.trim(), error };
}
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
  const capture = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  await rows("Improve project search").first().waitFor();

  const started = await thread(
    "start",
    ".",
    "ASK",
    "--title",
    "Pick a color",
    "--worktree",
    "main",
    "--wait",
  );
  assert.equal(started.code, 2, started.error);
  const id = /[\da-f-]{36}/.exec(started.error)![0];
  await rows("Pick a color").first().click();
  await page.getByText("Which color?").first().waitFor();
  await chat.getByText("From the command line").waitFor();
  await capture("asks");
  const shown = JSON.parse((await thread("show", id, "--json")).out);
  assert.equal(shown.status, "needs input");
  assert.notEqual(shown.worktree, project.root);
  assert.equal(await Bun.file(join(shown.worktree, "src/search.ts")).exists(), true);

  assert.deepEqual(await thread("send", id, "Blue", "--wait"), {
    code: 0,
    out: "It is Blue.",
    error: "",
  });
  await chat.getByText("It is Blue.").waitFor();
  assert.equal(
    (await thread("configure", id, "--provider", "claude", "--model", "claude-opus-5-6")).code,
    0,
  );
  await page.getByRole("button", { name: /opus/i }).first().waitFor();
  await capture("configured");
  // The page and the command agree, also after the page saved and loaded again.
  assert.equal(
    (await thread("send", id, "SAY Done in the worktree.", "--wait")).out,
    "Done in the worktree.",
  );
  await chat.getByText("Done in the worktree.", { exact: true }).waitFor();
  assert.equal(agent.inputs.at(-1)!.cwd, shown.worktree);
  assert.equal(agent.inputs.at(-1)!.provider, "claude");
  await page.reload();
  await rows("Pick a color").first().click();
  await chat.getByText("Done in the worktree.", { exact: true }).waitFor();
  assert.equal(await rows("Pick a color").count(), 1);
  assert.match((await thread("configure", id)).out, /^claude\/claude-opus-5-6/);

  await page.setViewportSize({ width: 520, height: 900 });
  await capture("narrow");
  assert.deepEqual(errors, []);
  console.log("Thread commands verified. Screenshots: " + shots);
} finally {
  await browser?.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
