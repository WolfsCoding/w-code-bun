import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { production } from "@w-code/connect/clerk";
import { memorySecrets, osSecrets } from "@w-code/connect/secrets";
import { createAccount } from "@w-code/connect/session";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web, or after build with --native. Loads Clerk's public sign-in form from the
// network. Never signs in: the signed-in state is a made-up session against a fake Clerk and relay.
const native = process.argv.includes("--native");
const output = resolve("artifacts/connect");
await mkdir(output, { recursive: true });
const project = await fixture();
const assets = repoPath("dist");
const picture = "https://example.com/avatar.svg";
const saved = JSON.stringify({
  issuer: production.issuer,
  client: "fake-client-token",
  profile: { sessionId: "sess_fixture", name: "Orbit Demo", email: "demo@example.com", picture },
});

const calls: string[] = [];
let offline = false;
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
    // Only public UI configuration comes from Clerk. Never forward the fixture token.
    if (method === "GET" && url.pathname === "/v1/environment") return fetch(url);
    if (method === "GET" && url.pathname === "/v1/me/sessions/active") {
      return Response.json([
        {
          id: "sess_fixture",
          status: "active",
          last_active_at: Date.now(),
          expire_at: Date.now() + 3600000,
          abandon_at: Date.now() + 3600000,
          latest_activity: {
            id: "activity_fixture",
            device_type: "Windows",
            browser_name: "Chrome",
            browser_version: "145",
            is_mobile: false,
            ip_address: "192.0.2.1",
            city: "Berlin",
            country: "DE",
          },
        },
      ]);
    }
    if (method === "GET" && url.pathname === "/v1/client") {
      const user = {
        object: "user",
        id: "user_fixture",
        first_name: "Orbit",
        last_name: "Demo",
        image_url: picture,
        has_image: true,
        email_addresses: [
          {
            object: "email_address",
            id: "idn_demo",
            email_address: "demo@example.com",
            verification: { status: "verified" },
          },
        ],
        primary_email_address_id: "idn_demo",
        external_accounts: [],
        phone_numbers: [],
        web3_wallets: [],
        passkeys: [],
        created_at: Date.now(),
        updated_at: Date.now(),
      };
      return Response.json({
        response: {
          object: "client",
          id: "client_fixture",
          last_active_session_id: "sess_fixture",
          sessions: [
            {
              object: "session",
              id: "sess_fixture",
              status: "active",
              user,
              expire_at: Date.now() + 3600000,
              abandon_at: Date.now() + 3600000,
              last_active_at: Date.now(),
              created_at: Date.now(),
              updated_at: Date.now(),
            },
          ],
        },
      });
    }
  }
  if (url.origin === production.relay && method === "GET") {
    assert.equal(auth, "Bearer fake.relay.jwt");
    if (offline) return new Response(null, { status: 503 });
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
            iosMajorVersion: 18,
            appVersion: "1.2.3",
            updatedAt: "2026-03-03T00:00:00Z",
            notifications: {
              enabled: true,
              notifyOnApproval: true,
              notifyOnInput: false,
              notifyOnCompletion: true,
              notifyOnFailure: false,
            },
            liveActivities: { enabled: false },
          },
        ],
      },
      "/v1/client/host-requests": { requests: [] },
      "/v1/client/t3chat-link": { available: true, link: { email: "chat@example.com", plan: "pro" } },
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
async function checkAccountMenu(page: Page) {
  const menu = page.getByRole("menu", { name: "W Connect account", exact: true });
  await menu.getByText("Orbit Demo", { exact: true }).waitFor();
  await menu.getByText("demo@example.com", { exact: true }).waitFor();
  await menu.getByText("Secured by Clerk", { exact: true }).waitFor();
  assert.equal(await menu.getByRole("menuitem").count(), 2);
}
async function signedIn(page: Page) {
  const avatar = settings(page).getByRole("button", { name: "W Connect account", exact: true });
  await avatar.waitFor();
  assert.equal(await avatar.textContent(), "");
  assert.equal(await signInButton(page).count(), 0);
  return avatar;
}

let browser: Browser | undefined;
try {
  if (native) {
    const build = process.env.WCB_VERIFY_BUILD === "1" ? "build/verify" : "build";
    const bin = repoPath(`apps/desktop/${build}/dev-win-x64/WCodeBun-dev/bin`);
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
          WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --force-color-profile=srgb --lang=en-US`,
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
        // A verify run leaves the user's w-code: links alone, so it has email only.
        await signInForm(page, "native-signin-form", false);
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
      await page.route(picture, (route) =>
        route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#546bc8"/><circle cx="16" cy="16" r="9" stroke="#fff" stroke-width="3" fill="none"/></svg>',
        }),
      );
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
    // As on a computer where w-code: links are the app's. Nothing is registered and no browser opens.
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
        await avatar.locator("img").waitFor();
        assert.equal(await avatar.locator("img").getAttribute("src"), picture);
        assert.equal(
          await settings(page)
            .getByText(/Orbit Demo|demo@example.com/)
            .count(),
          0,
        );
        await avatar.click();
        const manage = page.getByRole("menuitem", { name: "Manage account" });
        await checkAccountMenu(page);
        await shot(page, "account-menu");
        await page.keyboard.press("Escape");
        await manage.waitFor({ state: "hidden" });
        await page.setViewportSize({ width: 620, height: 700 });
        await avatar.locator("img").waitFor();
        await avatar.click();
        await checkAccountMenu(page);
        await manage.locator("span").waitFor();
        await page.setViewportSize({ width: 1550, height: 824 });
        await manage.click();
        const dialog = page.getByRole("dialog", { name: "W Connect account", exact: true });
        const frame = dialog.frameLocator("iframe");
        await frame.getByText("Profile details").waitFor({ timeout: 45000 });
        await frame.getByText("Orbit Demo", { exact: true }).waitFor();
        await frame.getByText("demo@example.com", { exact: true }).waitFor();
        await frame.getByText("Connected accounts", { exact: true }).waitFor();
        await frame.getByRole("button", { name: "Close modal" }).waitFor();
        async function checkDialogBounds() {
          const box = await dialog.boundingBox();
          const viewport = page.viewportSize()!;
          assert.ok(box && box.x >= 12 && box.y >= 12);
          assert.ok(Math.abs(2 * box.x + box.width - viewport.width) <= 1);
          assert.ok(Math.abs(2 * box.y + box.height - viewport.height) <= 1);
          const card = await frame.locator(".cl-userProfile-root > .cl-cardBox").boundingBox();
          assert.ok(
            card && Math.abs(card.width - box.width) <= 2 && Math.abs(card.height - box.height) <= 2,
          );
        }
        await shot(page, "account-profile");
        await checkDialogBounds();
        const label = await frame.getByText("Email addresses", { exact: true }).boundingBox();
        const email = await frame.getByText("demo@example.com", { exact: true }).boundingBox();
        assert.ok(label && email && email.x > label.x + label.width && Math.abs(email.y - label.y) < 10);
        await frame.getByText("Security", { exact: true }).click();
        await frame.getByText("Active devices", { exact: true }).waitFor();
        await frame
          .getByText(/Chrome/)
          .first()
          .waitFor();
        await shot(page, "account-security");
        await frame.getByText("W Connect", { exact: true }).click();
        await frame.getByText("Build station", { exact: true }).waitFor();
        await frame.getByText("1 of 10 tunnels in use").waitFor();
        await shot(page, "account-environments");
        assert.equal(await frame.getByText("T3 Chat", { exact: true }).count(), 0);
        await frame.getByText("Mobile clients", { exact: true }).click();
        await frame.getByText("Demo phone", { exact: true }).waitFor();
        await frame.getByText("Push notifications: On").waitFor();
        await frame.getByText("Live Activities: Off").waitFor();
        await frame.getByText("iOS 18 · W Code 1.2.3").waitFor();
        await frame.getByText("Alerts enabled for approvals, completions.").waitFor();
        await shot(page, "account-mobile");
        offline = true;
        await frame.getByRole("button", { name: "Refresh" }).click();
        await frame.getByText(/Could not load mobile clients/).waitFor();
        offline = false;
        await frame.getByRole("button", { name: "Try again" }).click();
        await frame.getByText("Demo phone", { exact: true }).waitFor();
        await frame.getByRole("button", { name: "Close modal" }).click();
        await dialog.waitFor({ state: "hidden" });
        await page.keyboard.press("Escape");
        await connectPage(page, "Account");
        await page.getByText("Managed tunnels in use · 1").waitFor();
        await page.getByText("Build station", { exact: true }).waitFor();
        await page.getByText("Demo phone · iOS", { exact: true }).waitFor();
        await page.getByText("Read-only account access", { exact: true }).waitFor();
        assert.equal(
          await page
            .locator(".wc-connect")
            .getByText(/Orbit Demo|demo@example.com/)
            .count(),
          0,
        );
        await shot(page, "panel-signed-in");
        const viewConnect = page.getByRole("button", { name: "View in account — W Connect" });
        await viewConnect.click();
        await frame.getByText("Build station", { exact: true }).waitFor({ timeout: 45000 });
        await page.mouse.click(8, 8);
        await dialog.waitFor({ state: "hidden" });
        await viewConnect.click();
        await frame.getByText("Build station", { exact: true }).waitFor({ timeout: 45000 });
        await page.setViewportSize({ width: 430, height: 680 });
        await frame.getByText("Build station", { exact: true }).waitFor();
        await shot(page, "account-compact");
        await checkDialogBounds();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await page.setViewportSize({ width: 1550, height: 824 });
        // Sign out from the panel's own avatar.
        await page
          .locator(".wc-connect")
          .getByRole("button", { name: /^W Connect account/ })
          .click();
        await checkAccountMenu(page);
        await shot(page, "panel-account-menu");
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
