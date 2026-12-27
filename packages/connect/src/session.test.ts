import { Database } from "bun:sqlite";
import { afterAll, afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { production, publishableKey, requestClerk } from "./clerk";
import { createConnect } from ".";
import { relayReader } from "./relay";
import { memorySecrets } from "./secrets";
import { callbackUrl, createAccount, type AccountOptions } from "./session";

const { issuer, relay } = production;
const assets = await mkdtemp(join(tmpdir(), "wcb-account-"));
await cp(resolve(import.meta.dir, "../../../apps/web/src/pages/account"), join(assets, "account"), {
  recursive: true,
});
afterAll(() => rm(assets, { recursive: true, force: true }));
type Call = { method: string; url: URL; auth: string | null; body: string };

/** A Clerk that hands out client tokens and one session, and a relay that trusts its JWT. */
function services() {
  const calls: Call[] = [];
  let client = "client-1";
  let down = false;
  const request = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const auth = new Headers(init?.headers).get("authorization");
    const body = init?.body instanceof Uint8Array ? Buffer.from(init.body).toString() : "";
    calls.push({ method, url, auth, body });
    if (down) throw Error("offline");
    const headers = { Authorization: "Bearer " + client };
    if (url.origin === issuer && url.searchParams.get("_is_native") === "1") {
      if (url.pathname === "/v1/client") return Response.json({ response: {} }, { headers });
      if (url.pathname === "/v1/client/sessions/sess_one/tokens/w-relay" && auth === "Bearer " + client)
        return Response.json({ jwt: "jwt-for-" + client }, { headers });
      return Response.json({ errors: [{ code: "resource_not_found" }] }, { status: 404 });
    }
    if (url.origin === relay && auth === "Bearer jwt-for-" + client) {
      if (url.pathname === "/v1/environments")
        return Response.json({
          environments: [
            {
              environmentId: "private-id",
              label: "Laptop",
              linkedAt: "2026-03-03T00:00:00Z",
              endpoint: { providerKind: "manual", httpBaseUrl: "https://private.example" },
            },
          ],
        });
      if (url.pathname === "/v1/client/t3chat-link")
        return Response.json({
          available: true,
          link: { email: "demo@example.org", plan: "pro", id: "private" },
          maxTunnelsOverride: 8,
        });
      if (url.pathname === "/v2/client/devices") return Response.json({ devices: [] });
      if (url.pathname === "/v1/client/host-requests") return Response.json({ requests: [] });
    }
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }) as typeof fetch;
  return {
    calls,
    request,
    rotate: (next: string) => (client = next),
    fail: (value: boolean) => (down = value),
  };
}

const open: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((item) => item.close()));
});
/** The file a waiting sign-in keeps its port in, and the forwarder Windows starts for a link. */
async function forwarder() {
  const dir = await mkdtemp(join(tmpdir(), "wcb-forwarder-"));
  open.push({ close: () => rm(dir, { recursive: true, force: true }) });
  const waiting = join(dir, "waiting");
  const forward = (...link: string[]) =>
    Bun.spawn([process.execPath, resolve(assets, "account/callback.js"), waiting, ...link]).exited;
  return { waiting, forward };
}
function account(options: Partial<AccountOptions> = {}) {
  const value = createAccount({ secrets: memorySecrets(), assets, ...options });
  open.push(value);
  const { origin, hash } = new URL(value.signIn().frame);
  const page = (method: string, body: unknown = null, headers: Record<string, string> = {}) =>
    fetch(origin + "/api/" + method, {
      method: "POST",
      headers: { authorization: "Bearer " + hash.slice(1), origin, ...headers },
      body: JSON.stringify(body),
    });
  return { ...value, page };
}
const clientRequest = { url: issuer + "/v1/client", method: "GET", contentType: null };
const profile = { sessionId: "sess_one", name: "Ada Lovelace", email: "ada@example.com" };

test("the Clerk proxy only reaches the Frontend API and keeps the client token on the host", async () => {
  const { request, calls } = services();
  for (const url of [
    "https://example.com/v1/client",
    issuer + "/oauth/token",
    issuer.replace("https://", "https://user@") + "/v1/client",
    issuer.replace("https:", "http:") + "/v1/client",
  ])
    await expect(requestClerk(production, { ...clientRequest, url }, "c", request)).rejects.toThrow(
      "invalid_request",
    );
  expect(calls).toEqual([]);
  const { client, result } = await requestClerk(
    production,
    {
      url: issuer + "/v1/client?x=1",
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body: btoa("a=b"),
    },
    "client-0",
    request,
  );
  expect(client).toBe("client-1");
  expect(result).toEqual({
    status: 200,
    headers: { "content-type": "application/json;charset=utf-8" },
    body: '{"response":{}}',
  });
  expect(calls[0]).toMatchObject({ method: "POST", auth: "Bearer client-0", body: "a=b" });
  expect(calls[0].url.search).toBe("?x=1&_is_native=1");
});

test("the account page is isolated and its API needs the capability", async () => {
  const { origin, page } = account();
  const html = await fetch(origin + "/");
  const policy = html.headers.get("content-security-policy")!;
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain(`script-src 'self' ${issuer} `);
  expect(policy).toContain("frame-ancestors http://127.0.0.1:*");
  expect(await html.text()).toContain("/account.js");
  expect((await fetch(origin + "/../package.json")).status).toBe(404);
  expect(await (await page("config")).json()).toEqual({
    issuer,
    publishableKey: publishableKey(production),
    browser: "none",
  });
  expect((await page("config", null, { authorization: "Bearer wrong" })).status).toBe(403);
  expect((await page("config", null, { origin: "http://127.0.0.1:1" })).status).toBe(403);
  expect((await page("constructor")).status).toBe(403);
});

test("sign-in stores the session on the host and a restart restores it", async () => {
  const { request, rotate } = services();
  const secrets = memorySecrets();
  const first = account({ secrets, request });
  expect(first.signIn().profile).toBeUndefined();
  expect(first.reader()).toBeUndefined();
  // Clerk hands a signed-out page an anonymous client. It is not a session yet.
  expect((await (await first.page("request", clientRequest)).json()).status).toBe(200);
  expect(await secrets.get()).toBeNull();
  expect((await first.page("profile", { ...profile, sessionId: "../x" })).status).toBe(400);
  expect((await first.page("profile", profile)).status).toBe(200);
  expect(first.signIn().profile).toEqual({ name: "Ada Lovelace", email: "ada@example.com" });
  expect(JSON.parse((await secrets.get())!)).toEqual({ issuer, client: "client-1", profile });
  // Clerk rotates the client token on a later response.
  rotate("client-2");
  await first.page("request", clientRequest);
  expect(JSON.parse((await secrets.get())!).client).toBe("client-2");

  const second = account({ secrets, request });
  await second.loaded;
  expect(second.signIn().profile?.name).toBe("Ada Lovelace");
  // A session saved for another Clerk instance is not this one's.
  const other = account({
    secrets,
    request,
    deployment: { ...production, issuer: "https://clerk.example" },
  });
  await other.loaded;
  expect(other.signIn().profile).toBeUndefined();
});

test("the relay reader uses a relay JWT and the workbench sees a projection only", async () => {
  const { request, calls, rotate, fail } = services();
  const secrets = memorySecrets(JSON.stringify({ issuer, client: "client-1", profile }));
  const signedIn = account({ secrets, request });
  await signedIn.loaded;
  const db = new Database(":memory:");
  const { connect, close } = createConnect(db, "demo", { account: signedIn, activity: () => 0 });
  expect((await connect({ type: "snapshot" })).account).toEqual({ phase: "loading" });
  const ready = await connect({ type: "refresh" });
  expect(ready.account).toMatchObject({
    phase: "ready",
    name: "Ada Lovelace",
    registrations: [{ label: "Laptop", managed: false }],
  });
  expect(ready.signIn?.profile?.email).toBe("ada@example.com");
  const listings = (sessionId: string, page = "w-connect") =>
    signedIn.page("listings", { sessionId, page });
  expect(await (await listings("sess_other")).json()).toEqual({ phase: "signedOut" });
  expect((await listings(profile.sessionId, "t3-chat")).status).toBe(400);
  expect(calls.some(({ url }) => url.pathname.endsWith("/t3chat-link"))).toBe(false);
  expect(await (await listings(profile.sessionId)).json()).toEqual({
    ...ready.account,
    tunnelLimit: 8,
  });
  expect(await (await listings(profile.sessionId, "mobile-clients")).json()).toMatchObject({
    devices: [],
    registrations: [],
  });
  const sent = JSON.stringify(ready);
  for (const secret of ["client-1", "jwt-for", "private", "sess_one"])
    expect(sent).not.toContain(secret);
  // One relay JWT per refresh, sent to the relay only. The client token goes to Clerk only.
  expect(calls.filter((call) => call.url.pathname.includes("/tokens/")).length).toBe(1);
  for (const call of calls)
    expect(call.auth).toBe(call.url.origin === relay ? "Bearer jwt-for-client-1" : "Bearer client-1");

  fail(true);
  expect((await connect({ type: "refresh" })).account).toEqual({ phase: "error" });
  fail(false);

  // Sign-out ends the Clerk client, clears the store and drops this account's listings.
  rotate("client-1");
  const out = await connect({ type: "signOut" });
  expect(out.account).toEqual({ phase: "signedOut" });
  expect(await (await listings(profile.sessionId)).json()).toEqual({
    phase: "signedOut",
  });
  expect(out.signIn?.profile).toBeUndefined();
  expect(await secrets.get()).toBeNull();
  expect(calls.at(-1)).toMatchObject({ method: "DELETE", auth: "Bearer client-1" });
  expect(calls.at(-1)!.url.href).toBe(issuer + "/v1/client?_is_native=1");
  expect(signedIn.reader()).toBeUndefined();
  close();
  db.close();
});

test("a sign-out in the account page clears the host session too", async () => {
  const secrets = memorySecrets(JSON.stringify({ issuer, client: "client-1", profile }));
  const signedIn = account({ secrets, request: services().request });
  await signedIn.loaded;
  const reader = signedIn.reader()!;
  expect(reader.current()).toBe(true);
  await signedIn.page("profile", null);
  expect(reader.current()).toBe(false);
  expect(await secrets.get()).toBeNull();
});

test("a sign-out that cannot clear the stored token leaves the account signed in", async () => {
  const stored = JSON.stringify({ issuer, client: "client-1", profile });
  const { calls, request, fail } = services();
  let locked = true;
  const secrets = {
    ...memorySecrets(stored),
    async delete() {
      if (locked) throw Error("The credential store refused the change.");
    },
  };
  const signedIn = account({ secrets, request });
  await signedIn.loaded;
  await expect(signedIn.signOut()).rejects.toThrow("refused");
  expect(signedIn.signIn().profile).toBeDefined();
  expect(calls.some((call) => call.method === "DELETE")).toBe(false);

  // Clerk being unreachable still signs this device out, and says so.
  locked = false;
  fail(true);
  await expect(signedIn.signOut()).rejects.toThrow("Clerk could not be reached");
  expect(signedIn.signIn().profile).toBeUndefined();
});

test("a browser sign-in returns only through the outstanding attempt", async () => {
  const opened: string[] = [];
  const browser = Promise.withResolvers<void>();
  let free = false;
  let listening = 0;
  const { waiting, forward } = await forwarder();
  const { origin, page } = account({
    callback: {
      available: () => free,
      listen(port) {
        expect("http://127.0.0.1:" + port).toBe(origin);
        listening++;
        writeFileSync(waiting, String(port));
        return () => listening--;
      },
      open(url) {
        opened.push(url);
        browser.resolve();
      },
    },
  });
  expect((await (await page("config")).json()).browser).toBe("taken");
  free = true;
  expect((await (await page("config")).json()).browser).toBe("ready");
  const provider =
    "https://github.com/login/oauth/authorize?client_id=abc&state=xyz&redirect_uri=" +
    encodeURIComponent(issuer + "/v1/oauth_callback");
  expect((await page("open", provider)).status).toBe(400);

  // Clerk can return a link for a provider that was never configured.
  await page("redirect");
  const unconfigured = await page("open", provider.replace("client_id=abc", "client_id="));
  expect(await unconfigured.text()).toBe("provider_unavailable");
  await page("redirect");
  expect(await (await page("open", "https://evil.example/login/oauth/authorize")).text()).toBe(
    "provider_unavailable",
  );
  expect(opened).toEqual([]);

  const redirect: string = await (await page("redirect")).json();
  expect(redirect).toStartWith(callbackUrl + "?__clerk_oauth_attempt=");
  const signedIn = page("open", provider);
  await browser.promise;
  expect(opened).toEqual([provider]);
  expect(listening).toBe(1);
  const back = (url: string, headers: Record<string, string> = {}) =>
    fetch(origin + "/callback", { method: "POST", body: url, headers });
  const returned = redirect + "&rotating_token_nonce=nonce";
  expect((await back(callbackUrl + "?__clerk_oauth_attempt=" + crypto.randomUUID())).status).toBe(403);
  expect((await back(returned, { origin: "https://evil.example" })).status).toBe(403);
  expect((await back(returned + "#fragment")).status).toBe(403);
  // Windows starts the forwarder for the link. It posts to the port the sign-in left for it.
  const forwarded = forward(returned);
  expect(await (await signedIn).json()).toEqual({ callbackUrl: returned });
  expect(await forwarded).toBe(0);
  expect(listening).toBe(0);
  expect((await back(returned)).status).toBe(403);
});

test("the forwarder hands over only the return link of a waiting sign-in", async () => {
  const received: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      received.push(await req.text());
      return new Response(null, { status: 204 });
    },
  });
  open.push({ close: () => server.stop(true) });
  const { waiting, forward } = await forwarder();
  const link = callbackUrl + "?__clerk_oauth_attempt=" + crypto.randomUUID();
  const returned = link + "&rotating_token_nonce=nonce&__clerk_status=verified";

  // Windows starts it for every w-code: link, also when no sign-in waits.
  expect(await forward(returned)).toBe(0);
  expect(received).toEqual([]);

  writeFileSync(waiting, String(server.port));
  const refused = [
    "w-code://w-code.wc-threads/open?__clerk_oauth_attempt=1",
    "w-code://other.extension/clerk-callback?__clerk_oauth_attempt=1",
    callbackUrl,
    callbackUrl + "?rotating_token_nonce=nonce",
    returned + "&folder=C%3A%5C",
    returned + "&__clerk_oauth_attempt=2",
    returned + "#fragment",
  ];
  expect(await Promise.all(refused.map((bad) => forward(bad)))).toEqual(refused.map(() => 0));
  // A quote in a link ends the argument Windows passes, so the rest arrives as more arguments.
  expect(await forward(returned, "--eval")).toBe(0);
  expect(received).toEqual([]);

  expect(await forward(returned)).toBe(0);
  expect(received).toEqual([returned]);
});

test("without a browser callback the page is told so", async () => {
  const { page } = account();
  expect(await (await page("redirect")).text()).toBe("callback_unavailable");
});

test("only an HTTPS relay origin receives a token", () => {
  for (const url of ["http://relay.example", "https://relay.example/path", "file:///relay"])
    expect(() => relayReader(url, async () => "jwt")).toThrow();
});

test("closing the account releases an outstanding browser callback exactly once", async () => {
  const started = Promise.withResolvers<void>();
  let released = 0;
  const signedIn = account({
    callback: {
      available: () => true,
      listen: () => () => {
        released++;
      },
      open: () => {
        started.resolve();
      },
    },
  });
  await signedIn.page("redirect");
  const url =
    "https://github.com/login/oauth/authorize?client_id=abc&state=xyz&redirect_uri=" +
    encodeURIComponent(issuer + "/v1/oauth_callback");
  const pending = signedIn.page("open", url).then(
    (response) => response.ok,
    () => false,
  );
  await started.promise;
  await signedIn.close();
  expect(await pending).toBeFalse();
  expect(released).toBe(1);
  await signedIn.close();
  expect(released).toBe(1);
});

test("account shutdown aborts an in-flight Clerk request", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const signedIn = account({
    request: ((_input: RequestInfo | URL, init?: RequestInit) => {
      started.resolve(init!.signal!);
      return new Promise<Response>(() => {});
    }) as typeof fetch,
  });
  const pending = signedIn.page("request", clientRequest).catch(() => undefined);
  const signal = await started.promise;
  await signedIn.close();
  expect(signal.aborted).toBeTrue();
  await pending;
});
