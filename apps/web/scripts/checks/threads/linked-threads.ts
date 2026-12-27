import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { memorySecrets } from "@w-code/connect/secrets";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
import type { Methods } from "@w-code/contracts";

async function start() {
  const project = await fixture();
  const secrets = memorySecrets();
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    remote: {
      profile: project.profile,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
      machineSecrets: () => secrets,
    },
  });
  async function call<M extends keyof Methods>(method: M, ...args: Parameters<Methods[M]>) {
    const response = await fetch(host.origin + "/api/" + method, {
      method: "POST",
      headers: { authorization: "Bearer " + new URL(host.url).hash.slice(1), origin: host.origin },
      body: JSON.stringify(args),
    });
    if (!response.ok) throw Error(await response.text());
    return (await response.json()) as ReturnType<Methods[M]>;
  }
  return {
    url: host.url,
    call,
    async close() {
      await host.close();
      await rm(project.profile, { recursive: true, force: true, maxRetries: 10 });
    },
  };
}

const here = await start();
const there = await start();
const browser = await chromium.launch();
try {
  await there.call("access", { type: "network", mode: "lan" });
  const { code } = await there.call("access", { type: "code", scopes: ["threads"] });
  const { machines } = await here.call("machines", {
    type: "add",
    link: code!.links[0].url,
    access: "read",
  });
  await here.call("machines", { type: "settings", id: machines[0].id, patch: { link: "read" } });
  const page = await browser.newPage({ viewport: { width: 1550, height: 940 }, locale: "en-US" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(6500);
  await page.goto(here.url);
  const local = page.getByRole("textbox", { name: "Message agent" });
  await local.waitFor();
  const settings = page.getByRole("dialog", { name: "Settings" });
  for (const alternate of [false, true]) {
    await page.keyboard.press("Control+,");
    await settings.getByRole("button", { name: "Environments", exact: true }).click();
    const list = settings.getByText("List", { exact: true });
    if (await list.count()) await list.first().click();
    const linked = settings.locator("#pref-linked-environments");
    await linked.getByRole("button", { name: /^Threads on / }).click();
    await linked
      .getByRole("button", { name: "Improve project search" })
      .click({ button: alternate ? "middle" : "left" });
    const conversation = page.getByRole("region", { name: "Linked thread" });
    await conversation.getByText(/An empty query returns/).waitFor();
    assert.equal(await conversation.getByRole("textbox").count(), 0);
    assert.equal(await local.isVisible(), !alternate);
    await conversation.getByRole("button", { name: "Close linked thread" }).click();
    await local.waitFor();
  }
  assert.deepEqual(errors, []);
  console.log("Linked threads open read-only in both destinations.");
} finally {
  await browser.close();
  await Promise.all([here.close(), there.close()]);
}
