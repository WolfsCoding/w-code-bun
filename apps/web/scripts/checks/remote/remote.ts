// Run after build:web. Another device: the sharing settings, a pairing code, one thread used
// from both sides, sign-out and revoking. The gateway stays on loopback and Tailscale is a fake,
// so nothing on this computer or its network changes. No provider is contacted. Screenshots go
// to the folder given, or artifacts/remote.
import { chromium, type Page } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/remote");
await mkdir(shots, { recursive: true });
const project = await fixture();
let finish = Promise.withResolvers<void>();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  connect: {},
  terminal: true,
  remote: {
    profile: project.profile,
    bind: { lan: "127.0.0.1", port: 0 },
    exec: async (command, args) => {
      assert.equal([command, ...args].join(" "), "tailscale status --json");
      const Self = { DNSName: "studio.example.ts.net.", TailscaleIPs: ["100.100.1.2"] };
      return { code: 0, stdout: JSON.stringify({ BackendState: "Running", Self }), stderr: "" };
    },
  },
  run: async (input, emit) => {
    const asked = input.prompt.split("Current request:\n").at(-1)!;
    emit({ type: "text", value: "Working on: " + asked });
    if (asked.startsWith("Hold")) await finish.promise;
    emit({ type: "text", value: "\n\nFinished " + asked.split(" ").at(-1) });
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
async function open(url: string, viewport: { width: number; height: number }) {
  // Each device has a storage of its own.
  const context = await browser.newContext({ viewport, locale: "en-US", reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    await route.fulfill({
      response,
      json: { ...(await response.json()), providers: { codex: true, claude: true } },
    });
  });
  await page.goto(url);
  return page;
}
async function shot(page: Page, name: string) {
  await page.mouse.move(2, 2);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
}
async function connectPanel(page: Page) {
  await page.keyboard.press("Control+k");
  const command = page.getByRole("combobox", { name: "Type a command", exact: true });
  await command.fill("W Connect");
  await command.press("Enter");
}
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const thread = (page: Page, name: string) =>
  page.locator(".threadbar").getByRole("button", { name, exact: true });
const answer = (page: Page, text: string) =>
  page.locator(".agent-chat .answer").getByText(text, { exact: true });
async function send(page: Page, text: string) {
  const input = page.getByLabel("Message agent");
  await input.fill(text);
  await input.press("Enter");
}

try {
  const desk = await open(host.url, { width: 1450, height: 950 });
  await thread(desk, "Add keyboard shortcuts").click();
  await connectPanel(desk);
  await button(desk, "Sharing & access").first().click();
  // Off until the user turns it on.
  const mode = desk.getByRole("group", { name: "Network access" });
  const pressed = () => mode.locator('[aria-pressed="true"]').innerText();
  await mode.waitFor();
  assert.equal(await pressed(), "Off");
  assert.ok(await button(desk, "Pair a device").isDisabled());
  await shot(desk, "off");

  await mode.getByRole("button", { name: "Local network" }).click();
  await button(desk, "Pair a device").click();
  const code = await desk.getByLabel("Pairing code").innerText();
  assert.match(code, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){2}$/);
  const gateway = new URL(await desk.locator(".wc-pair code").innerText()).origin;
  assert.notEqual(gateway, host.origin);
  await shot(desk, "code");

  // The other device follows the link.
  const phone = await open(gateway + "/pair#" + code, { width: 390, height: 780 });
  await phone.getByRole("heading", { name: /^Pair with / }).waitFor();
  assert.equal(await phone.getByLabel("Code").inputValue(), code);
  assert.equal(new URL(phone.url()).hash, "", "The code leaves the address bar");
  await phone.getByLabel("Name of this device").fill("Kitchen laptop");
  await shot(phone, "pair");
  await button(phone, "Pair").click();
  await phone.setViewportSize({ width: 1200, height: 800 });
  await thread(phone, "Add keyboard shortcuts").click();
  // The desk notices, and the used code goes away.
  await button(desk, "Revoke Kitchen laptop").waitFor();
  await desk.locator(".wc-pair").waitFor({ state: "detached" });
  await desk.locator(".wc-row", { hasText: "Kitchen laptop" }).getByText("Connected").waitFor();

  // Started at the desk, followed on the other device while it runs.
  await desk.getByRole("navigation", { name: "Thread Tools" }).getByRole("button").first().click();
  await send(desk, "Hold on to alpha");
  await answer(phone, "Working on: Hold on to alpha").waitFor();
  await button(phone, "Stop agent").waitFor();
  await shot(phone, "following");
  finish.resolve();
  await answer(phone, "Finished alpha").waitFor();
  await answer(desk, "Finished alpha").waitFor();
  // Started there, seen at the desk.
  await send(phone, "Continue with beta");
  await answer(desk, "Finished beta").waitFor();
  await answer(phone, "Finished beta").waitFor();
  for (const page of [desk, phone])
    assert.equal(await answer(page, "Finished beta").count(), 1, "No turn shows twice");
  await shot(desk, "both");

  // A reload keeps the device signed in, and its panel names the host.
  await phone.reload();
  await thread(phone, "Add keyboard shortcuts").click();
  await answer(phone, "Finished beta").waitFor();
  await connectPanel(phone);
  await button(phone, "Sign out").waitFor();
  await shot(phone, "device");

  // Revoked at the desk, the device is out at once and its session is gone.
  await connectPanel(desk);
  await button(desk, "Sharing & access").first().click();
  await button(desk, "Revoke Kitchen laptop").click();
  await phone.waitForURL(gateway + "/pair");
  assert.equal(await phone.evaluate(() => localStorage.getItem("device")), null);
  await desk.getByText("No device is paired.", { exact: true }).waitFor();
  // The used code is no way back.
  await phone.getByLabel("Code").fill(code);
  await button(phone, "Pair").click();
  await phone.getByText("This code is wrong, expired or already used.").waitFor();
  await shot(phone, "refused");

  // Off closes the address for everyone.
  await mode.getByRole("button", { name: "Off" }).click();
  await desk.getByText("Only this computer can reach W Code.", { exact: true }).waitFor();
  await assert.rejects(fetch(gateway));
  assert.deepEqual(errors, []);
  console.log("Remote access works. Screenshots are in " + shots);
} catch (error) {
  let page = 0;
  for (const context of browser.contexts())
    for (const open of context.pages()) await shot(open, "failed-" + ++page);
  throw error;
} finally {
  finish.resolve();
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
