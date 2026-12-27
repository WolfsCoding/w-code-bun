// Run after build:web. No real account, paid session or device is needed.
import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { createDevices } from "@w-code/devices/host";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { standInAgents } from "@w-code/testing/standInAgents";
import { repoPath } from "@w-code/testing/repo";
const { profile, root, database } = await fixture();
await standInAgents(profile);
const pool = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    if (req.headers.get("authorization") !== "Bearer fixture-token")
      return new Response(null, { status: 401 });
    switch (new URL(req.url).pathname) {
      case "/v1/identity":
        return Response.json({ name: "fixture", role: "agent" });
      case "/v1/status":
        return Response.json({});
      case "/v1/catalog":
        return Response.json({
          platforms: [{ platform: "ios", modelRuntimes: { "iPhone 17": ["26.1"] } }],
        });
      default:
        return new Response(null, { status: 404 });
    }
  },
});
const kept = new Map<string, SecretStore>();
const devices = createDevices({ log: join(profile, "emulator.log"), env: { PATH: "" } });
const remote = (profile: string) => ({
  profile,
  bind: { lan: "127.0.0.1", port: 0 },
  machineSecrets: (key: string) => kept.get(key) ?? kept.set(key, memorySecrets()).get(key)!,
  exec: async () => ({ code: 1, stdout: "", stderr: "" }),
});
const away = join(profile, "away");
await mkdir(away);
const second = createDevices({ log: join(away, "emulator.log"), env: { PATH: "" } });
const there = startHost({
  database: join(away, "state.sqlite"),
  devices: second,
  connect: {},
  remote: remote(away),
  assets: repoPath("dist"),
  run: async () => {},
});
const host = startHost({
  database,
  root,
  devices,
  connect: {},
  remote: remote(profile),
  assets: repoPath("dist"),
  run: async () => {},
  mcpSecrets: (key) => kept.get(key) ?? kept.set(key, memorySecrets()).get(key)!,
});
const browser = await chromium.launch();
try {
  async function rpc(server: typeof host, method: string, ...args: unknown[]) {
    const response = await fetch(server.origin + "/api/" + method, {
      method: "POST",
      headers: { origin: server.origin, authorization: "Bearer " + new URL(server.url).hash.slice(1) },
      body: JSON.stringify(args),
    });
    assert.ok(response.ok, await response.clone().text());
    return response.json();
  }
  const page = await browser.newPage({ viewport: { width: 1350, height: 850 } });
  const shot = async (name: string) => {
    if (process.env.WCB_SHOTS_DIR)
      await page.screenshot({
        path: join(process.env.WCB_SHOTS_DIR, name + ".png"),
        animations: "disabled",
      });
  };
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(9000);
  await page.goto(host.url);
  const settings = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const hub = settings.getByRole("switch", { name: "Device hub" });
  const agent = settings.getByRole("switch", { name: "Agent device access" });
  async function visit() {
    await page.getByLabel("Settings", { exact: true }).click();
    await settings.getByRole("button", { name: "Devices", exact: true }).click();
  }
  async function add(name: string) {
    await button("Add source").click();
    await page.getByRole("menuitem", { name }).click();
  }
  await visit();
  assert.equal(await agent.isDisabled(), true);
  await settings.getByRole("button", { name: /Device hub: Not installed/ }).click();
  await button("Check versions").click();
  await button("Update").waitFor();
  await shot("device-versions");
  await page.keyboard.press("Escape");
  await add("Expo Simulators");
  const expo = page.getByRole("dialog", { name: "Add Expo host" });
  await expo.getByLabel("Idle minutes").fill("30");
  assert.equal(await button("Save host").isDisabled(), true);
  await expo.getByLabel("Idle minutes").fill("10");
  await shot("device-expo");
  await button("Save host").click();
  const expoRow = page.getByRole("group", { name: "Expo Simulators" });
  await expoRow.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await expoRow.waitFor({ state: "detached" });
  await add("Simlock pool");
  const simlock = page.getByRole("dialog", { name: "Add Simlock host" });
  await simlock.getByLabel("Gateway URL").fill(pool.url.origin + "/bad");
  assert.equal(await button("Save host").isDisabled(), true);
  await simlock.getByLabel("Gateway URL").fill(pool.url.origin);
  await simlock.getByLabel("Agent token", { exact: true }).fill("fixture-token");
  await simlock.getByText("Accepted as fixture.").waitFor();
  await shot("device-simlock");
  await button("Save host").click();
  await simlock.waitFor({ state: "detached" });
  await hub.click();
  await button("Simlock: iOS available").click();
  await page.getByRole("dialog", { name: "iOS available" }).waitFor();
  assert.ok(devices.state().devices.some((d) => d.name === "iPhone 17"));
  await shot("device-pool");
  await button("Simlock: Android not available").click();
  await settings.getByText("The pool has no Android devices.").waitFor();
  await agent.click();
  await hub.click();
  assert.equal(await agent.getAttribute("aria-checked"), "false");
  await page.reload();
  await visit();
  const row = page.getByRole("group", { name: "Simlock" });
  await row.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("dialog", { name: "Edit Simlock host" });
  assert.equal(await edit.getByLabel("Agent token", { exact: true }).inputValue(), "");
  await edit.getByText("Accepted as fixture.").waitFor();
  await edit.getByLabel("Lease minutes").fill("25");
  await button("Save host").click();
  await row.getByText(/released after 25 min/).waitFor();
  await row.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await row.waitFor({ state: "detached" });
  assert.equal(await [...kept.values()][0].get(), null);
  await settings.getByLabel("Project scope").click();
  await page.getByRole("option").nth(1).click();
  assert.equal(await hub.isDisabled(), true);
  assert.equal(await button("Add source").isDisabled(), true);
  await agent.click();
  assert.equal(await agent.getAttribute("aria-checked"), "true");
  await button("Reset Agents can use devices").click();
  assert.equal(await agent.getAttribute("aria-checked"), "false");
  await page.keyboard.press("Escape");
  await rpc(there, "access", { type: "network", mode: "lan" });
  const { code } = await rpc(there, "access", { type: "code" });
  const { machines } = await rpc(host, "machines", {
    type: "add",
    link: code.links[0].url,
    access: "full",
  });
  const linked = machines[0].id;
  await visit();
  await settings.getByLabel("Environment scope").click();
  await page.getByRole("option", { name: "All environments" }).click();
  await settings
    .getByText("Simulators and emulators installed on each environment's own machine.")
    .waitFor();
  await hub.click();
  await settings.getByText("Mixed", { exact: false }).waitFor({ state: "hidden" });
  await page.waitForFunction(
    () => document.querySelector('[aria-label="Device hub"]')?.getAttribute("aria-checked") === "true",
  );
  assert.equal(second.state().enabled, true);
  await add("Simlock pool");
  assert.equal(await page.getByLabel(/Agent token ·/).count(), 2);
  await button("Cancel").click();
  await hub.click();
  await page.keyboard.press("Escape");
  await rpc(host, "machines", { type: "settings", id: linked, patch: { link: "read" } });
  await visit();
  await settings.getByLabel("Environment scope").click();
  await page.locator('[role="option"][data-value="' + linked + '"]').click();
  await hub.waitFor();
  assert.equal(await hub.isDisabled(), true);
  assert.equal(await button("Add source").isDisabled(), true);
  assert.deepEqual(errors, []);
  console.log("Device settings, account editors, platform status and project overrides work");
} finally {
  await browser.close();
  await host.close();
  await there.close();
  pool.stop(true);
  await rm(profile, { recursive: true, force: true, maxRetries: 10 });
}
process.exit(0);
