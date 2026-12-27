import { Database } from "bun:sqlite";
import { mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright";
import { tip as title } from "@w-code/testing/ui";
import { createConnect, WindowDirectory } from "@w-code/connect";
import type { AccessSnapshot, GuestReply, MachineReply } from "@w-code/remote/types";
import { repoPath } from "@w-code/testing/repo";

// No listener or real account. Serve the production bundle through Playwright interception.
const output = resolve(process.argv[2] ?? "artifacts/connect");
await mkdir(output, { recursive: true });
const directory = new WindowDirectory();
const db = new Database(":memory:");
const errors: string[] = [];
let reachable = true;
let signedIn = true;
const browser = await chromium.launch();
const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const refreshDialog = (page: Page) =>
  page
    .getByRole("dialog", { name: "W Connect", exact: true })
    .getByLabel("Refresh", { exact: true })
    .click();
async function openConnect(page: Page, via: "palette" | "menu") {
  const menu = button(page, "Application Menu");
  await menu.waitFor();
  if (via === "palette") {
    await page.keyboard.press("Control+k");
    const command = page.getByRole("combobox", { name: "Type a command", exact: true });
    await command.fill("W Connect");
    await command.press("Enter");
  } else {
    await menu.click();
    await page.getByRole("menuitem", { name: "View", exact: true }).click();
    await page.getByRole("menuitem", { name: "W Connect", exact: true }).click();
  }
  await page.getByRole("navigation", { name: "W Connect pages" }).waitFor();
}
async function shot(page: Page, name: string) {
  await page.mouse.move(2, 2);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(output, name + ".png"), animations: "disabled" });
}
async function windowDemo(name: string, via: "palette" | "menu") {
  const host = createConnect(db, name, {
    directory,
    ports: "3773",
    activity: () => (name === "Studio" ? 2 : 0),
    account: name === "Notebook" ? { reader: () => fixtureAccount } : undefined,
    read: async (url) => {
      if (!reachable) throw Error();
      assert.equal(url.host, "127.0.0.1:3773");
      return { environmentId: "demo", label: "Build station", orchestrationProtocolVersion: 2 };
    },
  });
  await host.connect({ type: "rename", label: name });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 940 },
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(5000);
  page.once("close", () => host.close());
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== "https://workbench.invalid") return route.abort();
    const path = url.pathname;
    if (path === "/api/connect") {
      try {
        await route.fulfill({ json: await host.connect(req.postDataJSON()[0]) });
      } catch (e) {
        await route.fulfill({ status: 400, body: (e as Error).message });
      }
    } else if (path.startsWith("/api/")) {
      const values: Record<string, unknown> = {
        init: {
          projects: [{ id: "/demo/" + name, root: "/demo/" + name, name }],
          startProject: "/demo/" + name,
          windows: false,
          desktop: true,
          state: {
            threads: [],
            current: null,
            installed: [],
            theme: "midnight",
            fontSize: 13,
            wordWrap: false,
          },
          providers: { codex: false, claude: false },
        },
        git: { branch: "main", changes: [] },
        fetchRemote: { branch: "main", changes: [] },
        list: [],
        persist: true,
        windowTitle: true,
        projectImage: null,
        projectConfig: { actions: [], ignored: [] },
        takePromptLinks: [],
        cliInfo: { version: "1.0.0", actions: [], signedIn: true },
        usageLimits: [],
        checkedOut: {},
        projectRemotes: {},
        folderMissing: false,
        openTargets: [],
        lowResources: {},
        hostPower: {},
        tasks: { paused: false, zone: "UTC", tasks: [] },
        outsideAgents: { agents: [], requests: [] },
        access: {
          label: name,
          network: "off",
          port: 0,
          endpoints: [],
          tailscale: { state: "missing" },
          tailscaleServe: false,
          alerts: "off",
          devServers: false,
          devices: [],
        } satisfies AccessSnapshot,
        machines: { machines: [], distros: [], forwards: [] } satisfies MachineReply,
        guests: { links: [] } satisfies GuestReply,
      };
      const key = path.slice(5);
      // They answer once a scheduled task or an agent did something, and none does here.
      if (key === "taskEvents" || key === "agentEvents") return;
      if (!Object.hasOwn(values, key)) {
        errors.push("Unexpected request " + path);
        return route.abort();
      }
      await route.fulfill({ json: values[key] });
    } else if (/^\/[a-zA-Z0-9._-]*$/.test(path)) {
      await route.fulfill({ path: join(repoPath("dist"), path === "/" ? "index.html" : path.slice(1)) });
    } else await route.abort();
  });
  await page.goto("https://workbench.invalid/");
  await openConnect(page, via);
  await page.getByText("Local environment", { exact: true }).waitFor();
  await page
    .locator('.panel-title img[src="/connect.svg"]')
    .evaluate((img: HTMLImageElement) => img.decode());
  return page;
}
const fixtureAccount = {
  name: "Orbit Demo",
  current: () => signedIn,
  environments: async () => [
    {
      environmentId: "station",
      label: "Build station",
      linkedAt: "2026-03-03T00:00:00Z",
      endpoint: { providerKind: "cloudflare_tunnel" },
    },
  ],
  requests: async () => [
    { reported: { hostName: "Studio" }, status: "pending", expiresAt: "2099-01-01T00:00:00Z" },
  ],
  devices: async () => [
    {
      label: "Demo phone",
      platform: "ios",
      notifications: { enabled: true },
      liveActivities: { enabled: false },
    },
  ],
};
try {
  const a = await windowDemo("Notebook", "palette"),
    b = await windowDemo("Studio", "menu");
  await b.getByRole("navigation", { name: "W Connect pages" }).getByText("Sharing & access").click();
  await b.getByRole("switch", { name: "Discoverable on this desktop" }).click();
  await title(a, "Refresh").click();
  await button(a, "Add environment").click();
  await button(a, "Add").click();
  await button(a, "Link an environment").click();
  await button(a, "Request access").click();
  await title(b, "Refresh").click();
  await button(b, "Approve").waitFor();
  const code = (await b.getByText(/Waiting for approval · /).textContent())!.split(" · ")[1];
  await a.getByText("Compare " + code, { exact: false }).waitFor();
  await title(b, "Expand W Connect").click();
  await shot(b, "approval");
  await button(b, "Approve").click();
  await button(b, "Revoke").waitFor();
  await title(a, "Refresh").click();
  await a.getByText(/Reachable · 2 active jobs/).waitFor();
  await title(a, "More actions for Studio").click();
  await a.getByRole("menuitem", { name: "Pin", exact: true }).click();
  await shot(a, "panel");
  await title(a, "Expand W Connect").click();
  const find = a.getByRole("searchbox", { name: "Find a machine" });
  await find.fill("studio");
  await find.press("Enter");
  await a.getByText(/Reachable · 2 active jobs/).waitFor();
  await find.fill("");
  await title(a, "Zoom in").click();
  await title(a, "Fit the map to view").click();
  await shot(a, "map");
  await button(a, "List").click();
  reachable = false;
  await refreshDialog(a);
  await a.getByText(/Offline · http/).waitFor();
  await shot(a, "offline");
  reachable = true;
  await button(a, "Reconnect").click();
  await a.getByText(/Reachable · http/).waitFor();
  await button(b, "Revoke").click();
  await refreshDialog(a);
  await a.getByText(/Access revoked/).waitFor();
  await button(a, "Reconnect").click();
  await refreshDialog(b);
  await button(b, "Deny").click();
  await refreshDialog(a);
  await a.getByText(/Request denied/).waitFor();
  await button(a, "Account").click();
  await a.getByText("Managed tunnels in use · 1").waitFor();
  await shot(a, "account-fixture");
  signedIn = false;
  await refreshDialog(a);
  await a.getByText("Signed out", { exact: true }).waitFor();
  await a.keyboard.press("Escape");
  await a.getByRole("dialog", { name: "W Connect", exact: true }).waitFor({ state: "hidden" });
  await a.setViewportSize({ width: 980, height: 740 });
  for (const name of ["Account", "Environments", "Sharing & access"]) {
    await a
      .getByRole("navigation", { name: "W Connect pages" })
      .getByText(name, { exact: true })
      .click();
    assert.equal(
      await a.locator(".wc-body").evaluate((el) => el.scrollWidth > el.clientWidth),
      false,
      name,
    );
  }
  await button(a, "Environments").click();
  // A fresh approval is bound to the receiving window's lifetime.
  await button(a, "Reconnect").click();
  await refreshDialog(b);
  await button(b, "Approve").click();
  await button(b, "Revoke").waitFor();
  await title(a, "Refresh").click();
  await a.getByText(/Reachable · 2 active jobs/).waitFor();
  await b.close();
  await title(a, "Refresh").click();
  await a.getByText(/Access revoked/).waitFor();
  assert.equal(await a.getByText(/2 active jobs/).count(), 0);
  await title(a, "More actions for Studio").click();
  await shot(a, "environment-menu");
  await a.getByRole("menuitem", { name: "Remove environment…", exact: true }).click();
  await shot(a, "remove-environment");
  await a.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  await title(a, "More actions for Studio").click();
  await a.getByRole("menuitem", { name: "Remove environment…", exact: true }).click();
  await button(a, "Remove").click();
  await a.getByText("No linked environments", { exact: true }).waitFor();
  await button(a, "Conversation").click();
  await a.getByRole("navigation", { name: "W Connect pages" }).waitFor({ state: "hidden" });
  await openConnect(a, "menu");
  await a.getByText("No linked environments", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log("W Connect UI passed", output);
} finally {
  await browser.close();
  db.close();
}
