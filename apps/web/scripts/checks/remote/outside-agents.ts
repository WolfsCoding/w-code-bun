// Run after build:web. An MCP client signs in to W Code the way an agent in a terminal does: the
// user turns it on, compares the code with the page in the browser and picks what the agent may do.
// The client then starts a thread, and the user takes its access away. Everything stays on loopback,
// and no CLI and no model is asked.
import { chromium, type Page } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { startHost } from "@w-code/server";
import { connectServer } from "@w-code/mcp/client";
import { startSignIn } from "@w-code/mcp/oauth";
import { scriptedAgent } from "@w-code/testing/agentFixture";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/outside-agents");
await mkdir(shots, { recursive: true });
const project = await fixture();
const agent = scriptedAgent();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  connect: {},
  run: agent.run,
  remote: {
    profile: project.profile,
    bind: { lan: "127.0.0.1", port: 0 },
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  },
});
const post = (name: string, ...args: unknown[]) =>
  fetch(host.origin + "/api/" + name, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
const browser = await chromium.launch();
const errors: string[] = [];
async function open(url: string, width: number, height: number) {
  const context = await browser.newContext({
    viewport: { width, height },
    locale: "en-US",
    reducedMotion: "reduce",
    colorScheme: "dark",
  });
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);
  return page;
}
async function connectPanel(page: Page) {
  await page.keyboard.press("Control+k");
  const command = page.getByRole("combobox", { name: "Type a command", exact: true });
  await command.fill("W Connect");
  await command.press("Enter");
  await page.getByRole("button", { name: "Sharing & access" }).first().click();
}
async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
}
try {
  const desk = await open(host.url, 1450, 950);
  await desk.locator(".threadbar [data-thread]").first().click();
  await connectPanel(desk);
  const section = desk.locator("section").filter({
    has: desk.getByRole("heading", { name: "Outside agents" }),
  });
  const toggle = section.getByRole("switch");
  assert.equal(await toggle.getAttribute("aria-checked"), "false");
  await section.scrollIntoViewIfNeeded();
  await shot(desk, "off");
  await toggle.click();
  const command = await section.getByText("claude mcp add").innerText();
  const url = /http:\S+\/mcp/.exec(command)![0];
  await section.getByRole("button", { name: "Copy for Other MCP clients" }).scrollIntoViewIfNeeded();
  await shot(desk, "on");

  const flow = await startSignIn(url);
  const tab = await open(flow.url, 700, 560);
  const dialog = desk.getByRole("dialog", { name: "Connect W Code Bun" });
  await dialog.waitFor();
  const code = (await dialog.getByLabel("Code").innerText()).trim();
  assert.equal((await tab.locator("output").innerText()).trim(), code);
  await shot(tab, "page");
  await dialog.getByRole("radio", { name: /^Auto Supported/ }).check();
  await shot(desk, "dialog");
  assert.ok((await post("preferences", "device", { mode: "light" })).ok);
  await desk.reload();
  await dialog.waitFor();
  await shot(desk, "dialog-light");
  await desk.setViewportSize({ width: 420, height: 760 });
  await shot(desk, "dialog-narrow");
  await desk.setViewportSize({ width: 1450, height: 950 });
  await dialog.getByRole("radio", { name: /^Auto Supported/ }).check();
  await dialog.getByRole("button", { name: "Allow Auto" }).click();
  await tab.getByText("You are signed in").waitFor();
  const { access } = await flow.done;
  await dialog.waitFor({ state: "detached" });

  const signal = AbortSignal.timeout(20_000);
  const headers = [{ name: "Authorization", value: "Bearer " + access, sensitive: true }];
  const client = await connectServer(
    { name: "wcode", transport: { type: "http", url, headers } },
    project.root,
    signal,
  );
  const call = async (name: string, args: object) => {
    const answer = await client.request("tools/call", { name, arguments: args }, signal);
    return JSON.parse((answer.content as { text: string }[])[0].text);
  };
  const { thread } = await call("start_thread", {
    project: project.root,
    prompt: "SAY Three files changed.",
    title: "Count the changes",
  });
  assert.equal((await call("wait_for_thread", { thread })).reply, "Three files changed.\n");
  await desk
    .locator(".threadbar [data-thread]")
    .filter({ hasText: "Count the changes" })
    .first()
    .click();
  await desk.getByText("From W Code Bun").waitFor();
  await desk.locator(".chat-log").getByText("Three files changed.", { exact: true }).waitFor();

  await connectPanel(desk);
  const revoke = section.getByRole("button", { name: "Revoke W Code Bun" });
  await revoke.scrollIntoViewIfNeeded();
  await shot(desk, "signed-in-light");
  await revoke.click();
  await revoke.waitFor({ state: "detached" });
  await assert.rejects(call("list_projects", {}), /401/);
  await toggle.click();
  await section.getByText("claude mcp add").waitFor({ state: "detached" });
  await assert.rejects(fetch(url));
  assert.deepEqual(errors, []);
  console.log("Outside agents verified. Screenshots: " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
