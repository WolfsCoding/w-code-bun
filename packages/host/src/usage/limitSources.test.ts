import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { quotaSources } from "@w-code/agents/fixtures/quota-sources";
import { readLimitSource } from "@w-code/agents/limitSources";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { limitSources } from "./limitSources";

const now = Date.now();
let fake: ReturnType<typeof quotaSources>;
let db: Database;
let kept: Map<string, SecretStore>;
let sources: ReturnType<typeof limitSources>;
beforeEach(() => {
  fake = quotaSources({ now });
  db = new Database(":memory:");
  kept = new Map();
  const secrets = (key: string) => kept.get(key) ?? kept.set(key, memorySecrets()).get(key)!;
  sources = limitSources(db, secrets, new AbortController().signal);
});
afterEach(async () => {
  db.close();
  await fake.stop();
});

test("an HTTP source reports its windows, and its token stays in the credential store", async () => {
  const [added] = await sources.save({
    kind: "http",
    label: "",
    url: fake.origin + "/quota",
    token: fake.token,
  });
  expect(added).toMatchObject({ kind: "http", label: new URL(fake.origin).host, token: true });
  expect(JSON.stringify([sources.list(), db.query("SELECT * FROM limitSources").all()])).not.toContain(
    fake.token,
  );
  expect(await sources.read()).toMatchObject([
    {
      id: added.id,
      accounts: [
        {
          label: "My coding plan",
          windows: [{ label: "Monthly budget", usedPercent: 35, resetsAt: now + 240 * 3600000 }],
        },
      ],
    },
  ]);
  const [secret] = kept.values();
  expect(await sources.remove(added.id)).toEqual([]);
  expect(await secret.get()).toBeNull();
  expect(await sources.read()).toEqual([]);
});

test("an edited source keeps its place, and its token only for the server it was entered for", async () => {
  const http = { kind: "http", label: "Quotas", url: fake.origin + "/page", token: fake.token };
  const [{ id }] = await sources.save(http);
  await sources.save({ ...http, label: "Other", url: "http://127.0.0.1:1/", token: "" });
  const [first] = kept.values();
  const moved = { ...http, label: "Mine", url: fake.origin + "/quota", token: "" };
  expect(await sources.save(moved, id)).toMatchObject([
    { id, label: "Mine", url: moved.url, token: true },
    { label: "Other", token: false },
  ]);
  expect((await sources.read())[0]).toMatchObject({ accounts: [{ label: "My coding plan" }] });
  // Another server would get to know the token.
  const away = { ...moved, url: "http://127.0.0.1:2/quota" };
  await expect(sources.save(away, id)).rejects.toThrow("The address is on another server.");
  await expect(sources.save({ ...moved, kind: "hub" }, id)).rejects.toThrow("Invalid quota source");
  await expect(sources.save(moved, "gone")).rejects.toThrow("no longer exists");
  expect(sources.list()[0]).toMatchObject({ url: moved.url });
  // A new token replaces the old one, which is deleted.
  await sources.save({ ...away, token: "new-token" }, id);
  expect(await first.get()).toBeNull();
  expect(await [...kept.values()].at(-1)!.get()).toBe("new-token");
});

test("a hub reports each Codex and Claude account, and the ones it cannot read", async () => {
  await sources.save({ kind: "hub", label: "Team hub", url: fake.hub, token: fake.key });
  const [hub] = await sources.read();
  expect(hub).toMatchObject({
    label: "Team hub",
    skipped: ["xai"],
    accounts: [
      {
        label: "person1@example.com",
        provider: "codex",
        windows: [
          { label: "Session", usedPercent: 20, minutes: 300 },
          { label: "Weekly", usedPercent: 55, minutes: 10080 },
        ],
      },
      {
        label: "person2@example.com",
        provider: "claude",
        windows: [
          { label: "Session", usedPercent: 10, resetsAt: now + 3600000 },
          { label: "Weekly", usedPercent: 90 },
          { label: "Fable", usedPercent: 5 },
        ],
      },
      { label: "person3@example.com", error: "The provider refused the hub (HTTP 403)." },
    ],
  });
  // Only the usage endpoints are asked, and no account's token is named.
  const calls = fake.seen.flatMap(({ body }) => (body ? [body] : []));
  expect(calls).toHaveLength(3);
  expect(calls[0]).toMatchObject({
    method: "GET",
    url: "https://chatgpt.com/backend-api/wham/usage",
    header: { Authorization: "Bearer $TOKEN$", "Chatgpt-Account-Id": "workspace-1" },
  });
});

test("a failure is named without the address, the answer or the key", async () => {
  const read = (path: string, kind: "http" | "hub" = "http", token = "wrong-token") =>
    readLimitSource({ kind, url: fake.origin + path }, token).then(
      () => "read",
      (error: Error) => error.message,
    );
  expect(await read("/quota")).toBe("The source answered with HTTP 401.");
  expect(await read("/hub", "hub")).toBe("The hub answered with HTTP 401.");
  expect(await read("/large")).toBe("The source sent more than 1 MB.");
  expect(await read("/page")).toBe("The source did not answer with JSON.");
  expect(await read("/other")).toBe("The source did not answer with a quota list of version 1.");
  expect(await read("/elsewhere", "http", fake.token)).toStartWith("The source could not be reached");
  await fake.stop();
  expect(await read("/quota")).toStartWith("The source could not be reached");
});

test("addresses that hold a password, other schemes and a hub without a key are refused", async () => {
  const add = (patch: object) =>
    sources.save({ kind: "http", label: "", url: fake.origin, token: "", ...patch });
  for (const url of ["", "file:///etc/passwd", "http://me:secret@example.com/"])
    await expect(add({ url })).rejects.toThrow("Enter an http or https address without a user name.");
  await expect(add({ kind: "hub" })).rejects.toThrow("A hub needs its management key.");
  await expect(add({ token: "two\r\nlines" })).rejects.toThrow("Invalid quota source");
  expect(sources.list()).toEqual([]);
});
