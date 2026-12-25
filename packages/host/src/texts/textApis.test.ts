import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { textApiServer } from "@w-code/agents/fixtures/text-apis";
import type { TextRequest } from "@w-code/agents/textGeneration";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { defaults, resolvePreferences } from "@w-code/preferences";
import { textApis } from "./textApis";
import { textWriter, type TextKind } from "./texts";

let fake: ReturnType<typeof textApiServer>;
let db: Database;
let kept: Map<string, SecretStore>;
let apis: ReturnType<typeof textApis>;
beforeEach(() => {
  fake = textApiServer();
  db = new Database(":memory:");
  kept = new Map();
  const secrets = (key: string) => kept.get(key) ?? kept.set(key, memorySecrets()).get(key)!;
  apis = textApis(db, secrets, new AbortController().signal);
});
afterEach(async () => {
  db.close();
  await fake.stop();
});
const openai = () => ({ kind: "openai", label: "Mine", url: fake.openai, key: fake.key });
const anthropic = () => ({ kind: "anthropic", label: "", url: fake.anthropic + "/", key: fake.key });
const request = { prompt: "Describe it", keys: ["subject", "body"] as const, timeout: 5000 };
const ask = (id: Parameters<typeof apis.write>[0], signal = new AbortController().signal) =>
  apis.write(id, { ...request, signal });

test("an OpenAI-compatible API writes texts, and its key stays in the credential store", async () => {
  expect(await apis.models(openai())).toEqual(["maker/large", "maker/mini:free"]);
  const [added] = await apis.add(openai(), " maker/mini:free ");
  expect(added).toEqual({
    ...{ id: added.id, kind: "openai", label: "Mine", url: fake.openai, model: "maker/mini:free" },
  });
  const saved = JSON.stringify([apis.list(), db.query("SELECT * FROM textApis").all()]);
  expect(saved).not.toContain(fake.key);
  expect(await ask(added.id)).toMatchObject({
    subject: "Ignore case in project search.",
    body: "- Trim the query first",
  });
  const { headers, body } = fake.seen.at(-1)!;
  expect(headers.get("authorization")).toBe("Bearer " + fake.key);
  expect(body).toMatchObject({ model: "maker/mini:free", messages: [{ role: "user" }] });
  expect(body.messages[0].content).toMatch(/"required":\["subject","body"\][^]*Describe it$/);
  const [secret] = kept.values();
  expect(await apis.remove(added.id)).toEqual([]);
  expect(await secret.get()).toBeNull();
  await expect(ask(added.id)).rejects.toThrow("no longer exists");
});

test("the Anthropic API gets its own headers, and its models come in pages", async () => {
  expect(await apis.models(anthropic())).toEqual(["claude-large", "claude-small"]);
  const [added] = await apis.add(anthropic(), "claude-small");
  expect(added.label).toBe(new URL(fake.anthropic).host);
  expect((await ask(added.id)).subject).toBe("Ignore case in project search.");
  const { path, headers, body } = fake.seen.at(-1)!;
  expect(path).toBe("/anthropic/v1/messages");
  expect(headers.get("x-api-key")).toBe(fake.key);
  expect(headers.get("anthropic-version")).toBe("2023-06-01");
  expect(headers.get("authorization")).toBeNull();
  expect(body.max_tokens).toBe(8192);
});

test("a generator is saved only after its model answered, and an error never repeats the key", async () => {
  const wrong = { ...openai(), key: "wrong-key" };
  await expect(apis.add(wrong, "maker/large")).rejects.toThrow(
    "Mine rejected the API key: Incorrect API key provided: ….",
  );
  await expect(apis.add(openai(), "gone")).rejects.toThrow("does not have that model or address");
  await expect(apis.add(openai(), "cut")).rejects.toThrow("reached its output limit");
  await expect(apis.add(openai(), "--resume")).rejects.toThrow("Enter a model ID.");
  await expect(apis.add({ ...anthropic(), key: "" }, "claude-small")).rejects.toThrow(
    "Enter an API key.",
  );
  await expect(apis.add({ ...openai(), url: "ftp://example.com" }, "x")).rejects.toThrow("http");
  // The key must not follow a redirect.
  await expect(apis.models({ ...openai(), url: fake.moved })).rejects.toThrow("could not be reached");
  expect(fake.seen.filter(({ path }) => path === "/v1/models")).toEqual([]);
  expect(apis.list()).toEqual([]);
  expect(kept.size).toBe(0);
});

test("a changed model is checked before it replaces the old one", async () => {
  const [{ id }] = await apis.add(openai(), "maker/large");
  await expect(apis.setModel(id, "gone")).rejects.toThrow("does not have that model");
  expect(apis.list()[0].model).toBe("maker/large");
  expect((await apis.setModel(id, "maker/mini:free"))[0].model).toBe("maker/mini:free");
  expect(await apis.test(id)).toBe(true);
  // Someone emptied the credential store.
  for (const secret of kept.values()) await secret.delete();
  await expect(apis.test(id)).rejects.toThrow("not in this computer's credential store");
});

test("settings send texts to a generator, but review guides stay with an agent", async () => {
  const [{ id }] = await apis.add(openai(), "maker/large");
  const asked: string[] = [];
  const spent: unknown[] = [];
  async function agent<Key extends string>({ provider, keys }: TextRequest<Key>) {
    asked.push(provider);
    return Object.fromEntries(keys.map((key) => [key, "agent"])) as Record<Key, string>;
  }
  const texts = textWriter(agent, (call) => spent.push(call), undefined, apis);
  const write = (kind: TextKind) =>
    texts.write({
      ...{ kind, thread: "t", provider: "claude", keys: ["title"] },
      settings: { ...defaults, textProvider: id },
      prompt: () => "Name it",
    });
  expect(await write("title")).toMatchObject({ title: "Case-insensitive search" });
  expect([asked, spent]).toEqual([[], []]);
  expect(await write("guide")).toEqual({ title: "agent" });
  // A text can be stopped while the API writes it.
  const { asked: request, release } = fake.hold();
  const stopped = write("commit").catch((error: Error) => error.name);
  await request;
  expect(texts.cancel("commit", "t")).toBe(true);
  expect(await stopped).toBe("AbortError");
  release();
  await apis.remove(id);
  expect(await write("title")).toEqual({ title: "agent" });
  expect(asked).toEqual(["claude", "claude"]);
});

test("a policy that limits the agents turns generators off", () => {
  const id = `api:${crypto.randomUUID()}` as const;
  const limits = { providers: ["claude", "codex"] as ("claude" | "codex")[] };
  const policy = { organization: "Northstar", settings: {}, limits };
  const stored = { device: { textProvider: id }, project: {} };
  expect(resolvePreferences(stored).textProvider).toBe(id);
  expect(resolvePreferences({ ...stored, policy }).textProvider).toBe("thread");
});
