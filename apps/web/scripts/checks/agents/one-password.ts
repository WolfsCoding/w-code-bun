import { strict as assert } from "node:assert";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { memorySecrets } from "@w-code/connect/secrets";
import { callTool } from "@w-code/testing/agentFixture";
import { fixture } from "@w-code/testing/fixture";
import { fakeOp } from "@w-code/testing/opFixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Types 1Password references in the running workbench and checks what the
// agent is given. A stand-in for the 1Password CLI answers, so no real vault is read.
const project = await fixture();
const shots = resolve(process.argv[2] ?? "artifacts/one-password");
await mkdir(shots, { recursive: true });
const TOKEN = "npm_from-1password";
const op = await fakeOp(project.profile, { "op://Work/npm/token": TOKEN });

const stores = new Map<string, ReturnType<typeof memorySecrets>>();
const runs: RunInput[] = [];
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  onePassword: op.command,
  mcpSecrets(key) {
    if (!stores.has(key)) stores.set(key, memorySecrets());
    return stores.get(key)!;
  },
  run: async (input, emit) => {
    runs.push(input);
    if (runs.length === 1) {
      const own = input.mcp!.servers.find(({ name }) => name === "w-code")!;
      const answer = await callTool(own, "request_secret", {
        names: ["NPM_TOKEN"],
        reason: "To publish the package.",
      });
      const [file] = Object.values<string>(JSON.parse(answer.text).files);
      emit({ type: "text", value: (await readFile(file, "utf8")) === TOKEN ? "Published" : "Wrong" });
    } else emit({ type: "text", value: "Done " + runs.length });
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 900 }, colorScheme: "dark" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(8000);
  const capture = async (name: string) => {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const box = page.getByLabel("Message agent");
  const chat = page.locator(".agent-chat");
  const send = async (text: string) => {
    await box.fill(text);
    await tip(page, "Send message").click();
  };
  const settings = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => settings.getByRole("button", { name, exact: true });
  await page.goto(host.url);
  await tip(page, "Settings").waitFor();

  // The account to read from.
  await page.keyboard.press("Control+,");
  await button("General").click();
  const account = settings.getByRole("textbox", { name: "1Password account" });
  await account.fill("--config=x");
  await account.press("Enter");
  await settings.getByText("Enter an account that op account list shows.").waitFor();
  await account.fill("my.1password.com");
  await account.press("Enter");
  await settings.getByText(/that op account list shows\.$/).scrollIntoViewIfNeeded();
  await capture("account");

  // A header of an MCP server.
  await button("MCP servers").click();
  await settings.getByRole("button", { name: "Add server…" }).click();
  const dialog = page.getByRole("dialog", { name: "Add MCP server" });
  await dialog.getByLabel("Name", { exact: true }).fill("tracker");
  await dialog.getByRole("button", { name: "URL", exact: true }).click();
  await dialog.getByLabel("URL", { exact: true }).fill("https://tracker.example/mcp");
  await dialog.getByRole("button", { name: "Add header" }).click();
  await dialog.getByLabel("Name of header 1").fill("Authorization");
  await dialog.getByLabel("Value of header 1").fill("Bearer op://Work/npm/token");
  await capture("server");
  await dialog.getByRole("button", { name: "Add server" }).click();
  await settings.locator("#pref-mcp-tracker").waitFor();
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });

  // The card of an agent. A reference that leads nowhere leaves it open.
  await send("Publish the package");
  const card = page.getByRole("form", { name: "Secret requested" });
  const field = card.getByLabel("NPM_TOKEN");
  await field.fill("op://Work/gone/token");
  await card.getByRole("button", { name: "Save securely" }).click();
  await card.getByRole("alert").getByText("could not read op://Work/gone/token").waitFor();
  await capture("not-found");
  await field.fill("op://Work/npm/token");
  await card.getByRole("button", { name: "Save securely" }).click();
  await chat.getByText("Published", { exact: true }).waitFor();
  const tracker = runs[0].mcp!.servers.find(({ name }) => name === "tracker")!;
  assert.deepEqual(tracker.transport, {
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [{ name: "Authorization", value: "Bearer " + TOKEN, sensitive: true }],
  });

  // A secret the user attaches.
  await tip(page, "Attach files, folders or secrets").click();
  await page.getByRole("button", { name: "Attach secret…", exact: true }).click();
  const attach = page.getByRole("dialog", { name: "Attach secret" });
  await attach.getByLabel("Name").fill("NPM_TOKEN");
  await attach.getByLabel("Value").fill("op://Work/gone/token");
  await attach.getByRole("button", { name: "Attach", exact: true }).click();
  await attach.getByRole("alert").waitFor();
  await capture("attach");
  await attach.getByLabel("Value").fill("op://Work/npm/token");
  await attach.getByRole("button", { name: "Attach", exact: true }).click();
  await attach.waitFor({ state: "detached" });
  await send("Use it");
  await chat.getByText("Done 2", { exact: true }).waitFor();

  const folder = join(project.profile, "secrets");
  const kept = await Promise.all(
    (await readdir(folder)).map((name) => readFile(join(folder, name), "utf8")),
  );
  assert.deepEqual(kept, [TOKEN, TOKEN]);
  assert.ok(op.calls().every((call) => call.includes("--account=my.1password.com")));
  assert.equal((await page.content()).includes(TOKEN), false);
  const stored = await Promise.all([...stores.values()].map((store) => store.get()));
  assert.deepEqual(stored, ["Bearer op://Work/npm/token"]);
  assert.deepEqual(errors, []);
  console.log("1Password references verified. Screenshots in " + shots);
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
    () => {},
  );
}
