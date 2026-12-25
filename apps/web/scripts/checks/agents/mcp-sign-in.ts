import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { agentConfigs } from "@w-code/server/agents/agentConfigs";
import type { RunInput } from "@w-code/agents";
import { fixture } from "@w-code/testing/fixture";
import { oauthFixture } from "@w-code/testing/oauthFixture";
import { choose, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Signs in to a server and a provider that run here, and adds a server from
// made-up settings files of the agents. Secrets stay in memory.
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const tracker = oauthFixture();
const home = join(project.profile, "home");
const configs = agentConfigs({}, home);
await Bun.write(
  configs.claude.servers,
  JSON.stringify({
    mcpServers: {
      Tracker: { type: "http", url: tracker.url },
      docs: {
        command: "docs-mcp",
        args: ["--fast"],
        env: { DOCS_KEY: "written-secret", DOCS_REGION: "${REGION}" },
        timeout: 5,
      },
    },
  }),
);
await Bun.write(configs.codex.servers, `[mcp_servers.tracker]\nurl = "${tracker.url}"\n`);
const before = await Bun.file(configs.claude.servers).text();

const secrets = new Map<string, string>();
const runs: RunInput[] = [];
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  agentConfigs: configs,
  mcpSecrets: (key) => ({
    get: async () => secrets.get(key) ?? null,
    set: async (value) => void secrets.set(key, value),
    delete: async () => void secrets.delete(key),
  }),
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "text", value: "Done" });
  },
});
const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 1550, height: 900 },
    colorScheme: "dark",
  });
  const page = await context.newPage();
  const errors: string[] = [];
  const answers: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (/\/api\/(?!run|follow)/.test(response.url()))
      void response.text().then(
        (text) => answers.push(text),
        () => {},
      );
  });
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
  await page.goto(host.url);
  await tip(page, "Settings").waitFor();
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => settings.getByRole("button", { name, exact: true });
  const row = (name: string) => settings.locator("#pref-mcp-" + name);
  await button("MCP servers").click();

  // Both agents have the tracker, so it is offered once. No value written in a file is shown.
  await settings.getByText("Found in your agents").waitFor();
  await settings.getByText("Claude Code, Codex · All projects").waitFor();
  await capture("found");
  await button("Add docs…").click();
  const add = page.getByRole("dialog", { name: "Add MCP server", exact: true });
  await add.getByText("doesn't take these settings along: timeout.").waitFor();
  assert.equal(await add.getByLabel("Value of variable 1").inputValue(), "");
  assert.equal(await add.getByLabel("Value of variable 2").inputValue(), "${REGION}");
  await add.getByRole("button", { name: "Add server", exact: true }).click();
  await add.getByText("Enter a value, or remove it.").waitFor();
  await capture("found-dialog");
  await add.getByLabel("Value of variable 1").fill("typed-secret");
  await add.getByRole("button", { name: "Add server", exact: true }).click();
  await row("docs").waitFor();
  await button("Add docs…").waitFor({ state: "detached" });
  await button("Remove docs").click();
  await page.getByRole("button", { name: "Remove server" }).click();
  await row("docs").waitFor({ state: "detached" });
  assert.equal(await Bun.file(configs.claude.servers).text(), before, "the agent's file is unchanged");

  // The tracker, whose sign-in is cancelled, declined and then allowed.
  await button("Add tracker…").click();
  await add.getByText("W Code Bun registers a client itself.").waitFor();
  await add.getByRole("button", { name: "Add server", exact: true }).click();
  const start = async () => {
    const opened = context.waitForEvent("page");
    await button("Sign in to tracker").click();
    return opened;
  };
  const first = await start();
  await row("tracker").getByText("Approve the sign-in in your browser.").waitFor();
  await capture("waiting");
  await row("tracker").getByRole("button", { name: "Cancel" }).click();
  await button("Sign in to tracker").waitFor();
  assert.equal(await settings.getByRole("alert").count(), 0);
  await first.close();
  const second = await start();
  await second.getByRole("link", { name: "Deny" }).click();
  await second.getByRole("heading", { name: "You are not signed in" }).waitFor();
  await settings.getByText("tracker: The sign-in was declined.").waitFor();
  await second.close();
  const third = await start();
  await third.getByRole("link", { name: "Allow" }).click();
  await third.getByRole("heading", { name: "You are signed in" }).waitFor();
  if (shots) await third.screenshot({ path: join(shots, "callback.png") });
  await third.close();
  await button("Sign out of tracker").waitFor();
  await row("tracker").getByText("Signed in.").waitFor();
  await capture("signed-in");

  // The next turn carries the token, which is in the credential store alone.
  await button("Close").click();
  await page.getByLabel("Message agent").fill("Use the tracker");
  await tip(page, "Send message").click();
  await page.locator(".agent-chat").getByText("Done", { exact: true }).waitFor();
  const sent = runs[0].mcp!.servers.find(({ name }) => name === "tracker")!.transport;
  assert.ok(sent.type === "http" && tracker.accepts(sent.headers[0].value));
  const database = Buffer.from(await Bun.file(project.database).bytes()).toString("latin1");
  const wal = Bun.file(project.database + "-wal");
  const stored =
    database + ((await wal.exists()) ? Buffer.from(await wal.bytes()).toString("latin1") : "");
  for (const text of [stored, answers.join("\n")])
    assert.doesNotMatch(text, /access-[0-9a-f]{8}-|refresh-[0-9a-f]{8}-|written-secret|typed-secret/);

  // Signing out deletes it. A client of one's own can be entered instead.
  await page.keyboard.press("Control+,");
  await button("MCP servers").click();
  await button("Sign out of tracker").click();
  await button("Sign in to tracker").waitFor();
  assert.equal(secrets.size, 0);
  tracker.rules.registers = false;
  await button("Sign in to tracker").click();
  await settings.getByText("Enter the client's ID in its settings.").waitFor();
  await button("Edit tracker").click();
  const edit = page.getByRole("dialog", { name: "Edit MCP server", exact: true });
  await choose(edit.getByRole("combobox", { name: "Client registration" }), "manual");
  await edit.getByLabel("Client ID").fill(tracker.own.id);
  await edit.getByLabel("Client secret").fill(tracker.own.secret);
  await edit.getByLabel("Provider, if not").fill(tracker.origin + "/login");
  await capture("own-client");
  await edit.getByRole("button", { name: "Save server" }).click();
  await edit.waitFor({ state: "detached" });
  const fourth = await start();
  await fourth.getByRole("link", { name: "Allow" }).click();
  await fourth.getByRole("heading", { name: "You are signed in" }).waitFor();
  await button("Sign out of tracker").waitFor();
  assert.ok(!answers.join("\n").includes(tracker.own.secret));
  assert.deepEqual(errors, []);
  console.log("PASS signing in to MCP servers, and adding the ones the agents have");
} finally {
  await browser.close();
  await host.close();
  await tracker.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
