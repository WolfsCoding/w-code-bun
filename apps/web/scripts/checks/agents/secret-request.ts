// Run after build:web. An agent asks for secrets in the running workbench. A stand-in for Claude
// Code calls W Code's own server, reads the files it gets and then says their values, which must
// show nowhere: not in the page, not in the saved thread and not in the turn's history.
import { chromium } from "playwright";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { runAgentWith } from "@w-code/agents";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/secret-request");
await mkdir(shots, { recursive: true });
const project = await fixture();
const { profile } = project;

const claude = join(profile, "claude.ts");
await Bun.write(
  claude,
  `import { readFileSync } from "node:fs";
import { callTool } from ${JSON.stringify(repoPath("packages/testing/src/agentFixture.ts"))};
const out = (frame) => console.log(JSON.stringify(frame));
const say = (text) => {
  // In pieces, as Claude does.
  for (const piece of text.match(/.{1,5}/gs))
    out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: piece } } });
  out({ type: "assistant", message: { content: [{ type: "text", text }] } });
};
const { url, headers } = JSON.parse(readFileSync(process.argv[process.argv.indexOf("--mcp-config") + 1], "utf8")).mcpServers["w-code"];
const server = { transport: { type: "http", url, headers: Object.entries(headers).map(([name, value]) => ({ name, value })) } };
out({ type: "system", subtype: "init", session_id: "secret" });
const { text, isError } = await callTool(server, "request_secret", {
  names: ["NPM_TOKEN", "One-time password"], reason: "To publish the package.", url: "https://www.npmjs.com/settings/tokens" });
if (isError) say(text);
else {
  const values = Object.values(JSON.parse(text).files).map((file) => readFileSync(file, "utf8"));
  out({ type: "assistant", message: { content: [{ type: "tool_use", id: "cat", name: "Bash", input: { command: "echo " + values[0] } }] } });
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "cat", content: values.join(" ") }] } });
  say("Published with " + values.join(" and ") + ".");
}
out({ type: "result", subtype: "success", is_error: false });
process.exit(0);
`,
);
const start = () =>
  startHost({
    ...project,
    assets: repoPath("dist"),
    run: (input, emit) =>
      runAgentWith({ ...input, provider: "claude" }, emit, [process.execPath, claude]),
  });
let host = start();
const browser = await chromium.launch();
const errors: string[] = [];
const secrets = ["npm_4f9Qx7Lk2Vb8", "swordfish-92"];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme: "dark" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const chat = page.locator(".chat-log");
  const card = page.getByRole("form", { name: "Secret requested" });
  const input = page.getByRole("textbox", { name: /message/i }).first();
  async function send(text: string) {
    await input.fill(text);
    await tip(page, "Send message").click();
  }
  const capture = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });

  await send("Publish the package");
  await card.getByText("To publish the package.").waitFor();
  assert.equal(
    await card.getByRole("link", { name: "www.npmjs.com" }).getAttribute("href"),
    "https://www.npmjs.com/settings/tokens",
  );
  const save = card.getByRole("button", { name: "Save securely" });
  const [token, code] = [card.getByLabel("NPM_TOKEN"), card.getByLabel("One-time password")];
  assert.equal(await token.getAttribute("type"), "password");
  assert.ok(await token.evaluate((field) => field === document.activeElement));
  await token.fill(secrets[0]);
  assert.ok(await save.isDisabled());
  await code.fill(secrets[1]);
  await capture("card");
  await save.click();
  await chat.getByText("Published with •••• and ••••.").waitFor();
  await card.waitFor({ state: "detached" });
  await chat.getByText(/^Worked for/).click();
  await capture("answer");

  await send("Publish it again");
  await card.getByRole("button", { name: "Decline" }).click();
  await chat.getByText(/The user declined\./).waitFor();

  await page.waitForTimeout(400);
  const shown = await page.content();
  await host.close();
  for (const file of ["state.sqlite", ...(await readdir(profile))].filter((name) =>
    /sqlite|\.db/.test(name),
  )) {
    if (!(await Bun.file(join(profile, file)).exists())) continue;
    const data = Buffer.from(await Bun.file(join(profile, file)).arrayBuffer());
    for (const secret of secrets) assert.equal(data.includes(secret), false, `${secret} is in ${file}`);
  }
  for (const secret of secrets) assert.equal(shown.includes(secret), false);

  // The values are kept out after a restart too, as long as their files last.
  host = start();
  await page.goto(host.url);
  await chat.getByText("Published with •••• and ••••.").waitFor();
  assert.deepEqual(errors, []);
  console.log("Secret request verified. Screenshots in " + shots);
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  console.log(errors);
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
