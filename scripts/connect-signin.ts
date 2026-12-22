import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { browserCallback } from "../packages/connect/browser";
import { production } from "../packages/connect/clerk";
import { memorySecrets, osSecrets } from "../packages/connect/secrets";
import { createAccount } from "../packages/connect/session";
import { startHost } from "../packages/host";
import { fixture } from "./fixture";

// Run after build:web, or after build with --native. Loads Clerk's public sign-in form from the
// network. Never signs in: the signed-in state is a made-up session against a fake Clerk and relay.
const native = process.argv.includes("--native");
const output = resolve("artifacts/connect");
await mkdir(output, { recursive: true });
const project = await fixture();
const assets = resolve("dist");
const saved = JSON.stringify({
  issuer: production.issuer,
  client: "fake-client-token",
  profile: { sessionId: "sess_fixture", name: "Orbit Demo", email: "demo@example.com" },
});

const calls: string[] = [];
const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const auth = new Headers(init?.headers).get("authorization");
  calls.push(method + " " + url.origin + url.pathname);
  if (url.origin === production.issuer) {
    assert.equal(auth, "Bearer fake-client-token");
    assert.equal(url.searchParams.get("_is_native"), "1");
    if (method === "POST" && url.pathname === "/v1/client/sessions/sess_fixture/tokens/w-relay")
      return Response.json({ jwt: "fake.relay.jwt" });
    if (method === "DELETE" && url.pathname === "/v1/client") return Response.json({});
  }
  if (url.origin === production.relay && method === "GET") {
    assert.equal(auth, "Bearer fake.relay.jwt");
    const bodies: Record<string, unknown> = {
      "/v1/environments": {
        environments: [
          {
            environmentId: "station",
            label: "Build station",
            linkedAt: "2026-03-03T00:00:00Z",
            endpoint: { providerKind: "cloudflare_tunnel" },
          },
        ],
      },
      "/v2/client/devices": {
        devices: [
          {
            label: "Demo phone",
            platform: "ios",
            notifications: { enabled: true },
            liveActivities: { enabled: false },
          },
        ],
      },
      "/v1/client/host-requests": { requests: [] },
    };
    if (Object.hasOwn(bodies, url.pathname)) return Response.json(bodies[url.pathname]);
  }
  throw Error("Unexpected request " + method + " " + url.href);
}) as typeof fetch;

const errors: string[] = [];
function watch(page: Page) {
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
}
async function shot(page: Page, name: string) {
  await page.mouse.move(2, 2);
  await page.screenshot({ path: join(output, name + ".png"), animations: "disabled" });
}
const settings = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const signInButton = (page: Page) =>
  settings(page).getByRole("button", { name: "Sign in to W Connect", exact: true });
async function openSettings(page: Page) {
  await page.getByLabel("Settings", { exact: true }).click();
  await settings(page).waitFor();
}
/** The button opens Clerk's own form, on the account origin and never in the workbench document. */
async function signInForm(page: Page, name: string, social: boolean) {
  await signInButton(page).click();
  const dialog = page.getByRole("dialog", { name: "Sign in to W Connect" });
  const frame = dialog.frameLocator("iframe");
  await frame.locator(".cl-signIn-root").waitFor({ timeout: 45000 });
  await frame.getByLabel("Email address").waitFor();
  await frame.getByRole("button", { name: "Continue", exact: true }).waitFor();
  // Providers that return through a w-code: link are offered only where it can be received.
  assert.equal(await frame.locator(".cl-socialButtonsIconButton__github").isVisible(), social);
  assert.equal(await frame.getByText(/Use your email address\.$/).isVisible(), !social);
  assert.equal(await page.evaluate(() => "Clerk" in window), false);
  const src = new URL((await dialog.locator("iframe").getAttribute("src"))!);
  assert.notEqual(src.origin, new URL(page.url()).origin);
  await page.waitForTimeout(600);
  await shot(page, name);
  await dialog.getByLabel("Close", { exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
}
async function signedIn(page: Page) {
  const avatar = settings(page).getByRole("button", { name: "W Connect account — Orbit Demo" });
  await avatar.waitFor();
  assert.equal(await signInButton(page).count(), 0);
  return avatar;
}

let browser: Browser | undefined;
try {
  if (native) {
    const bin = resolve(
      process.env.WCB_VERIFY_BUILD === "1" ? "build/verify" : "build",
      "dev-win-x64/WCodeBun-dev/bin",
    );
    const store = osSecrets(project.profile);
    async function launch(run: (page: Page) => Promise<void>) {
      const socket = createServer();
      await new Promise<void>((r) => socket.listen(0, "127.0.0.1", () => r()));
      const { port } = socket.address() as { port: number };
      socket.close();
      const app = Bun.spawn([join(bin, "launcher.exe")], {
        cwd: bin,
        env: {
          ...process.env,
          WCB_VERIFY: "1",
          WCB_FOLDER: project.root,
          WCB_PROFILE: project.profile,
          WEBVIEW2_USER_DATA_FOLDER: join(project.profile, "webview"),
          WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --force-color-profile=srgb`,
        },
        stdout: "inherit",
        stderr: "inherit",
      });
      try {
        const endpoint = "http://127.0.0.1:" + port;
        for (let i = 0; i < 80; i++) {
          if (
            await fetch(endpoint + "/json/version").then(
              (r) => r.ok,
              () => false,
            )
          )
            break;
          if (app.exitCode !== null) throw Error("Electrobun exited with " + app.exitCode);
          await Bun.sleep(125);
        }
        browser = await chromium.connectOverCDP(endpoint, { timeout: 6000 });
        const context = browser.contexts()[0];
        const page = context.pages()[0] ?? (await context.waitForEvent("page", { timeout: 6000 }));
        watch(page);
        await page.setViewportSize({ width: 1550, height: 824 });
        await openSettings(page);
        await run(page);
      } finally {
        await browser?.close().catch(() => {});
        browser = undefined;
        Bun.spawnSync(["taskkill.exe", "/PID", String(app.pid), "/T", "/F"]);
        await app.exited;
        await Bun.sleep(1200);
      }
    }
    try {
      await launch(async (page) => {
        await signInButton(page).waitFor();
        // The real app claims w-code: links only if no other app on this computer owns them.
        const free = !!browserCallback("")?.available();
        console.log(free ? "w-code: links are free here." : "w-code: links are taken here: email only.");
        await signInForm(page, "native-signin-form", free);
      });
      // A made-up session in the real credential store, then two fresh processes.
      await store.set(saved);
      await launch(async (page) => {
        await signedIn(page);
        await shot(page, "native-signed-in");
      });
      await launch(async (page) => {
        await (await signedIn(page)).click();
        await page.getByRole("menuitem", { name: "Sign out" }).click();
        await signInButton(page).waitFor();
      });
      assert.equal(await store.get(), null);
    } finally {
      await store.delete();
    }
    assert.deepEqual(errors, []);
    console.log("W Connect native sign-in passed", output);
  } else {
    browser = await chromium.launch();
    const open = async (account: ReturnType<typeof createAccount>) => {
      const host = startHost({ ...project, assets, connect: { account } });
      const page = await browser!.newPage({ viewport: { width: 1550, height: 824 } });
      watch(page);
      await page.goto(host.url);
      return {
        page,
        async close() {
          await page.close();
          await host.close();
          await account.close();
        },
      };
    };
    // As on a computer where w-code: links are free. Nothing is registered and no browser opens.
    const callback = { available: () => true, listen: () => undefined, open() {} };
    const account = (secrets = memorySecrets()) =>
      createAccount({ secrets, assets, callback, request: fake });
    const connectPage = async (page: Page, name: string) => {
      await page.keyboard.press("Control+k");
      const command = page.getByRole("combobox", { name: "Type a command", exact: true });
      await command.fill("W Connect");
      await command.press("Enter");
      const nav = page.getByRole("navigation", { name: "W Connect pages" });
      await nav.getByText(name, { exact: true }).click();
    };

    // Signed out, against the real Clerk frontend.
    const real = await open(createAccount({ secrets: memorySecrets(), assets, callback }));
    await openSettings(real.page);
    await signInButton(real.page).waitFor();
    await shot(real.page, "settings-sign-in");
    await signInForm(real.page, "sign-in-form", true);
    await real.page.keyboard.press("Escape");
    await connectPage(real.page, "Account");
    await real.page.getByText("Signed out", { exact: true }).waitFor();
    await real.page
      .locator(".wc-connect")
      .getByRole("button", { name: "Sign in to W Connect", exact: true })
      .waitFor();
    await shot(real.page, "panel-signed-out");
    await real.close();
    const emailOnly = await open(createAccount({ secrets: memorySecrets(), assets }));
    await openSettings(emailOnly.page);
    await signInForm(emailOnly.page, "sign-in-form-email-only", false);
    await emailOnly.close();

    // A made-up session, then the same store in a second host: nothing to sign in again.
    const secrets = memorySecrets(saved);
    for (const restart of [false, true]) {
      const { page, close } = await open(account(secrets));
      await openSettings(page);
      const avatar = await signedIn(page);
      if (restart) {
        await avatar.click();
        await page.getByRole("menuitem", { name: "Manage account" }).waitFor();
        await shot(page, "account-menu");
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await connectPage(page, "Account");
        await page.getByText("Managed tunnels in use · 1").waitFor();
        await page.getByText("Build station", { exact: true }).waitFor();
        await page.getByText("Demo phone · iOS", { exact: true }).waitFor();
        await page.getByText("demo@example.com · Read-only account access").waitFor();
        await shot(page, "panel-signed-in");
        // Sign out from the panel's own avatar.
        await page
          .locator(".wc-connect")
          .getByRole("button", { name: /^W Connect account/ })
          .click();
        await page.getByRole("menuitem", { name: "Sign out" }).click();
        await page.getByText("Signed out", { exact: true }).waitFor();
        assert.equal(await page.getByText("Build station", { exact: true }).count(), 0);
        assert.equal(await secrets.get(), null);
        assert.ok(calls.includes("DELETE " + production.issuer + "/v1/client"));
        await openSettings(page);
        await signInButton(page).waitFor();
      } else await shot(page, "settings-signed-in");
      await close();
    }
    assert.deepEqual(errors, []);
    console.log("W Connect sign-in passed", output);
  }
} finally {
  await browser?.close().catch(() => {});
  await rm(project.profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 }).catch(() =>
    console.warn("Temporary profile still locked", project.profile),
  );
}
