import { strict as assert } from "node:assert";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost, type HostOptions } from "@w-code/server";
import { runAgentWith, type RunInput } from "@w-code/agents";
import type { SecretStore } from "@w-code/connect/secrets";
import { fixture } from "@w-code/testing/fixture";
import { choose, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. The real host and argument builder drive a fake CLI that repeats which
// servers and secrets it was given. No provider is contacted, and secrets stay in memory.
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const second = join(project.profile, "comet");
await mkdir(second);
// A project cannot bring a server along.
await Bun.write(join(second, ".mcp.json"), '{"mcpServers":{"planted":{"command":"planted"}}}');
await Bun.write(join(second, ".codex/config.toml"), '[mcp_servers.planted]\ncommand = "planted"\n');

const secrets = new Map<string, string>();
const mcpSecrets = (key: string): SecretStore => ({
  get: async () => secrets.get(key) ?? null,
  set: async (value) => void secrets.set(key, value),
  delete: async () => void secrets.delete(key),
});
const fake = repoPath("packages/agents/src/fixtures/fake-cli.ts");
const runs: RunInput[] = [];
const options: HostOptions = {
  ...project,
  assets: repoPath("dist"),
  mcpSecrets,
  run: async (input, emit) => {
    runs.push(input);
    await runAgentWith(input, emit, [process.execPath, fake, input.provider, "mcp"]);
  },
};
let host = startHost(options);
const browser = await chromium.launch();
const HEADER = "Bearer header-secret-value";
const TOKEN = "token-secret-value";
const sent: string[] = [];
const errors: string[] = [];
async function open(colorScheme: "dark" | "light" = "dark") {
  const page = await browser.newPage({ viewport: { width: 1550, height: 900 }, colorScheme });
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const providers = { codex: true, claude: true };
    await route.fulfill({ response, json: { ...(await response.json()), providers } });
  });
  // Everything the host answers, apart from the running streams.
  page.on("response", (response) => {
    if (/\/api\/(?!run|follow)/.test(response.url()))
      void response.text().then(
        (text) => sent.push(text),
        () => {},
      );
  });
  await page.goto(host.url);
  return page;
}
try {
  let page = await open();
  const settings = () => page.getByRole("dialog", { name: "Settings" });
  const row = (name: string) => settings().locator("#pref-mcp-" + name);
  const button = (name: string) => settings().getByRole("button", { name, exact: true });
  const dialog = (name: string) => page.getByRole("dialog", { name, exact: true });
  const capture = async (name: string) => {
    if (!shots) return;
    await page.mouse.move(0, 0);
    await page.evaluate(() => Promise.all(document.getAnimations().map((item) => item.finished)));
    await page.screenshot({ path: join(shots, name + ".png") });
  };
  async function showPage() {
    await page.keyboard.press("Control+,");
    await button("Tools").click();
    await settings().getByRole("button", { name: "Add server…" }).waitFor();
  }
  const closeSettings = async () => {
    await button("Close").click();
    await settings().waitFor({ state: "detached" });
  };
  /** Sends a prompt in the selected thread and returns what the CLI says it was given. */
  async function send(prompt: string) {
    const count = runs.length;
    await page.getByLabel("Message agent").fill(prompt);
    await tip(page, "Send message").click();
    await page.locator(".agent-chat").getByText(prompt, { exact: true }).waitFor();
    await tip(page, "Stop agent").waitFor({ state: "detached" });
    assert.equal(runs.length, count + 1);
    return added(runs.at(-1)!);
  }
  /** The servers from Settings. Each run also gets W Code's own. */
  function added(run: RunInput) {
    const [own, ...others] = run.mcp!.servers.map((server) => server.name);
    assert.equal(own, "w-code");
    return others;
  }
  const answer = (text: string) => page.locator(".agent-chat").getByText(text, { exact: true });

  // The second project, added as the page does.
  await tip(page, "Settings").waitFor();
  const comet = await page.evaluate(async (path) => {
    const response = await fetch("/api/addProject", {
      method: "POST",
      headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
      body: JSON.stringify([path]),
    });
    return (await response.json()).project.id as string;
  }, second);
  await page.reload();
  await tip(page, "Settings").waitFor();

  // Without servers a turn is given W Code's own only.
  assert.deepEqual(await send("No servers yet"), []);
  await answer("w-code:••••").waitFor();

  // A URL server with a secret header. The dialog says what is wrong first.
  await showPage();
  await button("Add server…").click();
  const add = dialog("Add MCP server");
  await add.getByRole("button", { name: "Add server", exact: true }).click();
  await add.getByText("Use lowercase letters and digits").waitFor();
  await add.getByLabel("Name", { exact: true }).fill("tracker");
  await add.getByRole("button", { name: "URL", exact: true }).click();
  await add.getByLabel("URL", { exact: true }).fill("tracker.example/mcp");
  await add.getByText("Enter an http:// or https:// URL.").waitFor();
  await add.getByLabel("URL", { exact: true }).fill("https://tracker.example/mcp");
  await add.getByRole("button", { name: "Add header" }).click();
  await add.getByLabel("Name of header 1").fill("Authorization");
  await add.getByText("Enter a value, or remove it.").waitFor();
  await add.getByLabel("Value of header 1").fill(HEADER);
  assert.equal(await add.getByLabel("Value of header 1").getAttribute("type"), "password");
  await capture("dialog-url-dark");
  await add.getByRole("button", { name: "Add server", exact: true }).click();
  await add.waitFor({ state: "detached" });
  await row("tracker").getByText("https://tracker.example/mcp").waitFor();
  assert.deepEqual([...secrets.values()], [HEADER]);

  // A command server for the first project only, with one secret and one plain variable.
  await button("Add server…").click();
  await add.getByLabel("Name", { exact: true }).fill("notes");
  await add.getByLabel("Command", { exact: true }).fill("notes-mcp");
  for (const [i, arg] of ["--root", "C:/My Notes"].entries()) {
    await add.getByRole("button", { name: "Add argument" }).click();
    await add.getByLabel(`Argument ${i + 1}`, { exact: true }).fill(arg);
  }
  await add.getByRole("button", { name: "Add variable" }).click();
  await add.getByLabel("Name of variable 1").fill("NOTES_TOKEN");
  await add.getByLabel("Value of variable 1").fill(TOKEN);
  await add.getByRole("button", { name: "Add variable" }).click();
  await add.getByLabel("Name of variable 2").fill("NOTES_MODE");
  await add.getByLabel("Value of variable 2").fill("fast");
  await add.getByRole("checkbox").nth(1).uncheck();
  const orbit = runs[0].cwd;
  await choose(add.getByRole("combobox", { name: "Available in" }), orbit);
  await capture("dialog-command-dark");
  await add.getByRole("button", { name: "Add server", exact: true }).click();
  await add.waitFor({ state: "detached" });
  await row("notes").getByText("Local", { exact: true }).waitFor();
  assert.equal(await row("tracker").getByText("Local", { exact: true }).count(), 0);

  // One that does not start, for the second project.
  await button("Add server…").click();
  await add.getByLabel("Name", { exact: true }).fill("broken");
  await add.getByLabel("Command", { exact: true }).fill("broken-mcp");
  await add.getByRole("button", { name: "Add argument" }).click();
  await add.getByLabel("Argument 1", { exact: true }).fill("fail");
  await choose(add.getByRole("combobox", { name: "Available in" }), comet);
  await add.getByRole("button", { name: "Add server", exact: true }).click();
  await add.waitFor({ state: "detached" });
  await row("broken").waitFor();

  // Editing shows that a secret is saved, never the secret.
  await button("Edit tracker").click();
  const edit = dialog("Edit MCP server");
  const saved = edit.getByLabel("Value of header 1");
  assert.equal(await saved.inputValue(), "");
  assert.equal(await saved.getAttribute("placeholder"), "Saved. Type to replace it.");
  assert.ok(await edit.getByRole("checkbox").isDisabled());
  await capture("dialog-edit-dark");
  await edit.getByLabel("Name of header 1").fill("X-Api-Key");
  await edit.getByRole("button", { name: "Save server" }).click();
  await edit.waitFor({ state: "detached" });
  assert.ok([...secrets.values()].includes(HEADER), "renaming a header keeps its secret");
  await closeSettings();

  // Codex in the first project: the server for all projects and its own.
  assert.deepEqual(await send("Codex in orbit"), ["tracker", "notes"]);
  await answer("w-code:•••• tracker:•••• notes:••••").waitFor();

  // Claude in the second project: the failing server is named, and the turn completes.
  const threadIn = async (id: string, provider: "codex" | "claude") => {
    await page.evaluate(
      async ([project, provider]) => {
        const id = crypto.randomUUID();
        const job = { workspace: project, id, turnId: id, provider, access: "full-access" };
        const response = await fetch("/api/run", {
          method: "POST",
          headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
          body: JSON.stringify({ ...job, prompt: "Hello from the other project" }),
        });
        const lines = (await response.text()).trim().split("\n");
        if (JSON.parse(lines.at(-1)!).type !== "end") throw Error(lines.at(-1));
      },
      [id, provider] as const,
    );
    return runs.at(-1)!;
  };
  for (const provider of ["claude", "codex"] as const) {
    const run = await threadIn(comet, provider);
    assert.equal(run.provider, provider);
    assert.equal(run.cwd, comet);
    assert.deepEqual(added(run), ["tracker", "broken"]);
  }
  await showPage();
  await row("broken").getByText("Failed in Claude Code: Connection closed").waitFor();
  await row("broken").getByText("Failed in Codex: Connection closed").waitFor();
  await row("tracker").getByText("Started in Claude Code").waitFor();
  assert.match((await row("tracker").textContent())!, /1 tool: echo/);
  assert.match((await row("tracker").textContent())!, /Codex got it and reported no problem/);
  await capture("page-dark");

  // One that an earlier version turned off reaches no turn. The list survives a new page and host.
  await closeSettings();
  await page.evaluate(async () => {
    const post = async (method: string, body: unknown[]) => {
      const headers = { authorization: "Bearer " + sessionStorage.getItem("session") };
      const init = { method: "POST", headers, body: JSON.stringify(body) };
      return (await fetch("/api/" + method, init)).json();
    };
    const list: { id: string; name: string }[] = await post("mcpServers", []);
    await post("enableMcpServer", [list.find(({ name }) => name === "tracker")!.id, false]);
  });
  assert.deepEqual(await send("Tracker is off"), ["notes"]);
  await page.close();
  await host.close();
  host = startHost(options);
  page = await open("light");
  await tip(page, "Settings").waitFor();
  await showPage();
  await row("tracker").getByText("Off. Agents don't get it.").waitFor();
  await button("Turn on tracker").click();
  await button("Turn on tracker").waitFor({ state: "detached" });
  await threadIn(comet, "claude");
  await button("Refresh server status").click();
  await row("broken").getByText("Failed in Claude Code: Connection closed").waitFor();
  await page.evaluate(async () => {
    await fetch("/api/preferences", {
      method: "POST",
      headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
      body: JSON.stringify(["device", { mode: "light" }]),
    });
  });
  await page.reload();
  await tip(page, "Settings").waitFor();
  await showPage();
  await row("broken").getByText("Failed in Claude Code: Connection closed").waitFor();
  await capture("page-light");
  await button("Edit notes").click();
  await capture("dialog-command-light");
  await page.keyboard.press("Escape");
  await dialog("Edit MCP server").waitFor({ state: "detached" });
  assert.ok(await settings().isVisible(), "Escape closes the dialog only");

  // Removing asks first, and deletes the secret with the server.
  await button("Remove tracker").click();
  const confirm = page.getByRole("alertdialog", { name: "Remove tracker?" });
  await capture("remove-light");
  await confirm.getByRole("button", { name: "Remove server" }).click();
  await row("tracker").waitFor({ state: "detached" });
  assert.deepEqual([...secrets.values()], [TOKEN]);
  await closeSettings();
  assert.deepEqual(await send("Tracker is gone"), ["notes"]);

  // Search finds the page.
  await page.keyboard.press("Control+,");
  await settings()
    .getByRole("searchbox")
    .or(settings().locator(".pref-search input"))
    .first()
    .fill("mcp");
  await settings()
    .getByRole("option", { name: /MCP servers/ })
    .first()
    .click();
  await row("notes").waitFor();

  // The secrets were in no answer to the page, not on the page, and in no file of the profile.
  const seen = [
    ...sent,
    await page.content(),
    JSON.stringify(await page.evaluate(() => ({ ...localStorage }))),
  ];
  await page.close();
  await host.close();
  for (const file of await readdir(project.profile))
    if (file.startsWith("state.")) seen.push(await readFile(join(project.profile, file), "latin1"));
  assert.ok(sent.some((text) => text.includes("tracker.example")));
  for (const text of seen) assert.ok(!/header-secret|token-secret/.test(text), text.slice(0, 200));
  assert.ok(runs.every((run) => !run.mcp?.servers.some((server) => server.name === "planted")));
  assert.deepEqual(errors, []);
  console.log("MCP servers verified.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
