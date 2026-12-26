import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { answerSignIn, oauthFixture } from "@w-code/testing/oauthFixture";
import type { McpServerInput } from "@w-code/mcp";
import { startSignIn } from "@w-code/mcp/oauth";
import { mcpStore } from "./mcp";

let db: Database;
let saved: Map<string, string>;
let tracker: ReturnType<typeof oauthFixture>;
let store: ReturnType<typeof mcpStore>;
/** Called when the credential store is about to take a value. */
let saving: (() => void) | undefined;
beforeEach(() => {
  saving = undefined;
  db = new Database(":memory:");
  saved = new Map();
  tracker = oauthFixture();
  store = mcpStore(
    db,
    (key) => ({
      get: async () => saved.get(key) ?? null,
      async set(value) {
        saving?.();
        saved.set(key, value);
      },
      delete: async () => void saved.delete(key),
    }),
    () => true,
  );
});
afterEach(async () => {
  store.close();
  await tracker.close();
  db.close();
});
const input = (extra: Partial<McpServerInput> = {}): McpServerInput => ({
  name: "tracker",
  transport: { type: "http", url: tracker.url, headers: [] },
  ...extra,
});
async function header() {
  const server = (await store.forTurn("a", "claude", {}))?.servers[0].transport;
  return server?.type === "http"
    ? server.headers.find(({ name }) => name === "Authorization")
    : undefined;
}
async function signedIn(extra?: Partial<McpServerInput>) {
  const [{ id }] = await store.save(input(extra));
  const url = await store.signIn(id);
  const done = store.signedIn(id);
  expect(await answerSignIn(url)).toContain("You are signed in");
  expect(await done).toMatchObject([{ signedIn: true }]);
  return id;
}

test("a turn gets the token of a sign-in, which only the credential store holds", async () => {
  await signedIn();
  const sent = await header();
  expect(sent).toMatchObject({ sensitive: true });
  expect(tracker.accepts(sent?.value)).toBe(true);
  const kept = JSON.stringify([db.query("SELECT * FROM mcpServers").all(), store.entries()]);
  expect(kept).not.toMatch(/access-|refresh-/);
});

test("signing out, and a new address, header or client, delete the sign-in", async () => {
  let id = await signedIn();
  expect(await store.signOut(id)).toMatchObject([{ signedIn: false }]);
  expect([saved.size, await header()]).toEqual([0, undefined]);
  for (const change of [
    { transport: { type: "http", url: tracker.origin + "/other", headers: [] } },
    {
      transport: {
        ...{ type: "http", url: tracker.url },
        headers: [{ name: "authorization", value: "Bearer ${TOKEN}" }],
      },
    },
    { client: { id: "another" } },
  ] satisfies Partial<McpServerInput>[]) {
    await store.remove(id);
    id = await signedIn();
    expect(await store.save(input({ id, name: "renamed" }))).toMatchObject([{ signedIn: true }]);
    expect(await store.save(input({ id, ...change }))).toMatchObject([{ signedIn: false }]);
    expect(saved.size).toBe(0);
  }
});

test("a token about to expire is renewed once for turns that start together", async () => {
  tracker.rules.lasts = 60;
  await signedIn();
  const first = tracker.log.length;
  tracker.rules.lasts = 3600;
  const [one, two] = await Promise.all([header(), header()]);
  expect(tracker.log.slice(first)).toEqual(["POST /login/token"]);
  expect(one?.value).toBe(two!.value);
  expect(tracker.accepts(one?.value)).toBe(true);
  expect((await header())?.value).toBe(one!.value);
  expect(tracker.log.length).toBe(first + 1);
});

test("a sign-in the provider ended is dropped, and Settings says so", async () => {
  tracker.rules.lasts = 60;
  await signedIn();
  tracker.revoke();
  expect(await store.forTurn("a", "claude", {})).toBeUndefined();
  expect(store.entries()).toMatchObject([
    {
      signedIn: false,
      statuses: [{ state: "failed", error: expect.stringContaining("Sign in again") }],
    },
  ]);
  expect(saved.size).toBe(0);
});

test("a new sign-in counts although a turn renewed or dropped the old one meanwhile", async () => {
  tracker.rules.lasts = 60;
  const id = await signedIn();
  for (const between of [() => {}, tracker.revoke]) {
    const url = await store.signIn(id);
    const done = store.signedIn(id);
    between();
    await store.forTurn("a", "claude", {});
    const before = new Set(saved.values());
    await answerSignIn(url);
    expect(await done).toMatchObject([{ signedIn: true }]);
    expect([...saved.values()].filter((value) => before.has(value))).toEqual([]);
  }
});

test("signing out holds although a turn renews the sign-in at that moment", async () => {
  tracker.rules.lasts = 60;
  const id = await signedIn();
  let out: Promise<unknown> | undefined;
  saving = () => void (out ??= store.signOut(id));
  await store.forTurn("a", "claude", {});
  await out;
  expect(store.entries()).toMatchObject([{ signedIn: false }]);
  expect(saved.size).toBe(0);
});

test("a provider that is away does not end a sign-in", async () => {
  tracker.rules.lasts = 60;
  await signedIn();
  await tracker.close();
  expect((await header())?.value).toStartWith("Bearer access-");
  expect(store.entries()).toMatchObject([{ signedIn: true }]);
});

test("declining, cancelling and a forged answer sign nobody in", async () => {
  const [{ id }] = await store.save(input());
  const declined = await store.signIn(id);
  const refusal = store.signedIn(id);
  expect(await answerSignIn(declined, "Deny")).toContain("declined");
  await expect(refusal).rejects.toThrow("The sign-in was declined.");

  const url = await store.signIn(id);
  const waiting = store.signedIn(id);
  const back = new URL(url).searchParams.get("redirect_uri")!;
  const forged = await fetch(back + "?code=stolen&state=guessed");
  expect(forged.status).toBe(400);
  store.cancelSignIn(id);
  await expect(waiting).rejects.toThrow("cancelled");
  await expect(fetch(back)).rejects.toThrow();
  expect(store.entries()).toMatchObject([{ signedIn: false }]);
  expect(saved.size).toBe(0);
});

test("the user's own client gives its secret only to a provider the user named", async () => {
  tracker.rules.registers = false;
  const [{ id }] = await store.save(input());
  await expect(store.signIn(id)).rejects.toThrow("Enter the client's ID");
  await store.remove(id);
  const client = { id: tracker.own.id, secret: { name: "Client secret", set: tracker.own.secret } };
  const [server] = await store.save(input({ client }));
  await expect(store.signIn(server.id)).rejects.toThrow("Enter that as the provider");
  await store.remove(server.id);
  expect(tracker.log).not.toContain("POST /login/token");
  await signedIn({ client: { ...client, issuer: tracker.origin + "/login" } });
  expect(tracker.accepts((await header())?.value)).toBe(true);
  expect(JSON.stringify(store.entries())).not.toContain(tracker.own.secret);
});

test("a server that describes another one, or an unsafe address, is refused", async () => {
  for (const [fault, reason] of [
    ["resource", "another server"],
    ["issuer", "offers no sign-in"],
    ["elsewhere", "offers no sign-in"],
  ] as const) {
    tracker.rules.fault = fault;
    await expect(startSignIn(tracker.url)).rejects.toThrow(reason);
  }
  await expect(startSignIn("http://tracker.example/mcp")).rejects.toThrow("https://");
});

test("a sign-in nobody answers ends by itself", async () => {
  const flow = await startSignIn(tracker.url, undefined, 1);
  await expect(flow.done).rejects.toThrow("took too long");
});

test("closing the store cancels the callback and discards a late sign-in", async () => {
  const [{ id }] = await store.save(input());
  const url = new URL(await store.signIn(id));
  const pending = store.signedIn(id);
  store.close();
  await expect(pending).rejects.toThrow("cancelled");
  await expect(fetch(url.searchParams.get("redirect_uri")!)).rejects.toThrow();
  expect(saved.size).toBe(0);
  expect(store.entries()).toMatchObject([{ signedIn: false }]);
});
