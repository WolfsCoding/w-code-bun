import { strict as assert } from "node:assert";
import { mkdir, rm, utimes } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { memorySecrets } from "@w-code/connect/secrets";
import type { Methods } from "@w-code/contracts";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
import { choose } from "@w-code/testing/ui";

const project = await fixture();
const shots = resolve(process.argv[2] ?? "artifacts/maintenance");
await mkdir(shots, { recursive: true });
const remote = (profile: string) => {
  const secrets = memorySecrets();
  return {
    profile,
    bind: { lan: "127.0.0.1", port: 0 },
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
    machineSecrets: () => secrets,
  };
};
const second = await fixture();
const linked = startHost({
  database: second.database,
  assets: repoPath("dist"),
  run: async () => {},
  remote: remote(second.profile),
});
const host = startHost({
  remote: remote(project.profile),
  database: project.database,
  assets: repoPath("dist"),
  run: async () => {},
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    locale: "en-US",
    viewport: { width: 1440, height: 1050 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(7500);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error.message);
  });
  const label = (name: string) => page.getByLabel(name, { exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const shot = (name: string) => page.screenshot({ path: join(shots, name + ".png") });
  async function open() {
    await page.goto("about:blank");
    await page.goto(host.url);
    await page.locator(".threadbar").waitFor();
    await page.keyboard.press("Control+,");
    await button("Maintenance").click();
    await label("Check provider versions").waitFor();
  }
  await open();
  assert.deepEqual(await page.locator(".pref-heading h2").allTextContents(), [
    "Updates",
    "Background activity",
    "Artifacts and logs",
    "Cleanup",
    "Diagnostics",
  ]);
  assert(await button("Delete now").isDisabled());
  await shot("01-maintenance");
  await label("Check provider versions").click();
  await choose(label("Background activity"), "battery-saver");
  await choose(label("Background activity"), "advanced");
  const git = label("Git fetch interval in seconds");
  assert.equal(await git.inputValue(), "0");
  assert.equal(await label("Pause on battery").getAttribute("aria-checked"), "true");
  await shot("02-advanced");
  await git.press("ArrowUp");
  assert.equal(await git.inputValue(), "5");
  await git.fill("75");
  await git.press("Enter");
  await choose(label("Shared background policy"), "performance");
  assert.equal(await git.inputValue(), "75");
  assert.equal(await label("Provider health interval in seconds").inputValue(), "60");
  await button("Done").click();
  await button("Configure advanced background activity").click();
  await button("Reset all").click();
  assert.equal(await git.inputValue(), "30");
  await button("Done").click();
  await label("Delete old browser artifacts").click();
  const draft = label("Delete old browser artifacts in days");
  await draft.fill("1");
  await draft.press("Escape");
  assert(await button("Delete now").isDisabled());
  const file = join(
    project.profile,
    "logs",
    basename(project.database, extname(project.database)) + ".jsonl.old",
  );
  await Bun.write(file, "retired");
  const old = new Date(Date.now() - 10 * 86400000);
  await utimes(file, old, old);
  await label("Delete old rotated logs").click();
  const days = label("Delete old rotated logs in days");
  await days.fill("9");
  await days.press("Enter");
  await button("Delete now").click();
  await page.getByText("Last run", { exact: false }).filter({ hasText: "1 removed" }).first().waitFor();
  assert(!(await Bun.file(file).exists()));
  await page.locator(".maintenance-report summary").click();
  await choose(label("Agent feedback"), "off");
  await shot("03-cleanup");
  await button("View diagnostics").click();
  await page.locator("#pref-report").waitFor();
  await page.locator(".pref-crumb button").click();
  await page.setViewportSize({ width: 480, height: 850 });
  await label("Delete old rotated logs in days").scrollIntoViewIfNeeded();
  await shot("04-narrow");
  await page.setViewportSize({ width: 1440, height: 1050 });
  await open();
  assert.equal(await label("Check provider versions").getAttribute("aria-checked"), "false");
  assert.equal(await days.inputValue(), "9");
  assert.equal(await label("Agent feedback").innerText(), "Off");
  await page.locator(".maintenance-report summary").waitFor();
  async function rpc<M extends keyof Methods>(
    target: typeof host,
    method: M,
    ...args: Parameters<Methods[M]>
  ) {
    const result = await fetch(target.origin + "/api/" + method, {
      method: "POST",
      headers: { authorization: "Bearer " + new URL(target.url).hash.slice(1), origin: target.origin },
      body: JSON.stringify(args),
    });
    if (!result.ok) throw Error(await result.text());
    return (await result.json()) as ReturnType<Methods[M]>;
  }
  await rpc(linked, "access", { type: "network", mode: "lan" });
  const { code } = await rpc(linked, "access", { type: "code" });
  const { machines } = await rpc(host, "machines", { type: "add", link: code!.links[0].url });
  await rpc(host, "machines", { type: "settings", id: machines[0].id, patch: { link: "full" } });

  await open();
  const scope = label("Environment scope");
  await choose(scope, machines[0].id);
  await page.locator('[aria-label="Check provider versions"][aria-checked="true"]').waitFor();
  await choose(label("Background activity"), "performance");
  await page.waitForFunction(() =>
    document.querySelector('[aria-label="Environment scope"]')?.matches(":enabled"),
  );
  assert.equal((await rpc(linked, "preferences")).device.backgroundProfile, "performance");
  assert.notEqual((await rpc(host, "preferences")).device.backgroundProfile, "performance");
  await button("View diagnostics").click();
  await page.locator("#pref-processes").waitFor();
  await button("Back to Maintenance").click();
  await choose(scope, "*");
  await page.getByText("Settings differ across environments.", { exact: false }).waitFor();
  await choose(label("Background activity"), "battery-saver");
  await page.waitForFunction(() =>
    document.querySelector('[aria-label="Environment scope"]')?.matches(":enabled"),
  );
  assert.equal((await rpc(linked, "preferences")).device.backgroundProfile, "battery-saver");
  assert.equal((await rpc(host, "preferences")).device.backgroundProfile, "battery-saver");
  await button("Delete now").click();
  await page.locator(".maintenance-report summary").waitFor();
  await rpc(host, "machines", { type: "settings", id: machines[0].id, patch: { link: "read" } });
  await open();
  await choose(scope, machines[0].id);
  await page.getByText("This selection includes a read-only environment.").waitFor();
  assert(await page.locator(".maintenance-fields").evaluate((e) => (e as HTMLElement).inert));
  assert.deepEqual(errors, []);
  console.log("Maintenance passed");
} finally {
  await browser.close();
  await host.close();
  await linked.close();
  await rm(second.profile, { recursive: true, force: true, maxRetries: 3 });
  await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
}
