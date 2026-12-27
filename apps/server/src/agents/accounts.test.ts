import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { fixture } from "@w-code/testing/fixture";
import { firstAccount, type AccountEntry, type AccountInput } from "@w-code/agents/accounts";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import type { Info, Job, WireEvent } from "@w-code/contracts";
import { accountStore } from "./accounts";
import { startHost } from "..";

const SECRET = "s3cret-value";
let folder: string;
let db: Database;
let saved: Map<string, string>;
let secrets: (key: string) => SecretStore;
let busy: string | undefined;
let program: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "wcb-accounts-"));
  program = await fakeProgram(folder, "claude", "claude", "account");
  db = new Database(":memory:");
  busy = undefined;
  saved = new Map();
  secrets = (key) => ({
    get: async () => saved.get(key) ?? null,
    set: async (value) => void saved.set(key, value),
    delete: async () => void saved.delete(key),
  });
});
afterEach(async () => {
  db.close();
  await rm(folder, { recursive: true, force: true });
});
const open = () =>
  accountStore(db, secrets, join(folder, "accounts"), ({ account }) => account === busy);
const work = (extra: Partial<AccountInput> = {}): AccountInput => ({
  provider: "claude",
  name: "Work",
  enabled: true,
  binary: program,
  args: [],
  env: [{ name: "GATEWAY_KEY", set: SECRET }],
  home: "",
  ...extra,
});
const added = (entries: AccountEntry[]) => entries.find((entry) => entry.id !== entry.provider)!;

test("instance IDs are validated, unique, immutable and never reused by a different account", async () => {
  const store = open();
  for (const requestedId of ["../work", "CON", "codex", "a/b", "constructor", ""]) {
    await expect(store.save(work({ requestedId }))).rejects.toThrow();
  }
  const input = work({ requestedId: "work-1", usageAccess: false });
  const entry = added(await store.save(input));
  expect(entry.id).toBe("work-1");
  expect(open().byId(entry.id).usageAccess).toBe(false);
  await expect(store.save({ ...entry, requestedId: "new-id" })).rejects.toThrow();
  await expect(store.save({ ...input, name: "Other" })).rejects.toThrow();
  await store.remove(entry.id);
  await expect(store.save(input)).rejects.toThrow("already been used");
});

test("project enablement overrides the device for a turn but never bypasses policy", async () => {
  const store = open();
  const entry = added(await store.save(work({ enabled: false })));
  const ref = { provider: "claude", account: entry.id } as const;
  expect(() => store.find(ref)).toThrow("turned off");
  expect((await store.launch(ref, true)).command).toEqual([program]);
  const denied = accountStore(
    db,
    secrets,
    folder,
    () => false,
    () => false,
  );
  expect(() => denied.find(ref, true)).toThrow("not allowed");
  await store.save({ ...entry, enabled: true });
  await expect(store.launch(ref, false)).rejects.toThrow("turned off");
  expect(store.find(ref).enabled).toBe(true);
});

test("a secret stays in the credential store and reaches the CLI only", async () => {
  const store = open();
  const entry = added(await store.save(work()));
  expect(JSON.stringify([entry, db.query("SELECT * FROM accounts").all()])).not.toContain(SECRET);
  const launch = await store.launch({ provider: "claude", account: entry.id });
  expect(launch.env).toMatchObject({
    GATEWAY_KEY: SECRET,
    CLAUDE_CONFIG_DIR: join(folder, "accounts", entry.id),
  });
  expect(launch.secrets).toEqual([SECRET]);
  // Another start reads the same account, and an unchanged save keeps its secret.
  await open().save({ ...entry, name: "Office" });
  expect([...saved.values()]).toEqual([SECRET]);
  saved.clear();
  await expect(store.launch({ provider: "claude", account: entry.id })).rejects.toThrow(
    "GATEWAY_KEY is gone",
  );
});

test("an added account gets none of the sign-ins the app was started with", async () => {
  const store = open();
  const { id } = added(await store.save(work({ env: [] })));
  const env = (await store.launch({ provider: "claude", account: id })).env!;
  expect("ANTHROPIC_API_KEY" in env && env.ANTHROPIC_API_KEY === undefined).toBeTrue();
  await store.save({ ...firstAccount("claude"), binary: program });
  expect((await store.launch({ provider: "claude" })).env).toEqual({});
});

test("a thread never moves to another account by itself", async () => {
  const store = open();
  const entry = added(await store.save(work()));
  const ref = { provider: "claude", account: entry.id } as const;
  await store.save({ ...entry, enabled: false });
  expect(() => store.find(ref)).toThrow("Work is turned off");
  // An account belongs to one provider.
  expect(() => store.find({ provider: "codex", account: entry.id })).toThrow("was removed");
  await store.save(entry);
  busy = entry.id;
  await expect(store.remove(entry.id)).rejects.toThrow("Stop the running threads of Work first");
  busy = undefined;
  await store.launch(ref);
  expect(existsSync(join(folder, "accounts", entry.id))).toBeTrue();
  await store.remove(entry.id);
  expect(existsSync(join(folder, "accounts", entry.id))).toBeFalse();
  expect(saved.size).toBe(0);
  await expect(store.launch(ref)).rejects.toThrow("was removed");
  await expect(store.remove("claude")).rejects.toThrow("no longer exists");
});

test("an agent the user adds needs a program, and gets its arguments as they are", async () => {
  const store = open();
  // Nothing is listed for it before one is added.
  expect(store.entries().some(({ provider }) => provider === "acp")).toBeFalse();
  const agent = work({ provider: "acp", name: "OpenCode", binary: "", args: ["acp", "--print-logs"] });
  await expect(store.save(agent)).rejects.toThrow("Enter the command that starts the agent");
  const { id } = added(await store.save({ ...agent, binary: program }));
  expect(await store.launch({ provider: "acp", account: id })).toMatchObject({
    command: [program],
    args: ["acp", "--print-logs"],
  });
  // It has the name of a provider that is off, which cannot be turned on next to it.
  await expect(store.save({ ...firstAccount("opencode"), enabled: true })).rejects.toThrow("this name");
  await expect(store.launch({ provider: "acp" })).rejects.toThrow("was removed");
});

test("a provider with one account takes no second one and no arguments", async () => {
  const store = open();
  await expect(store.save(work({ provider: "kiro", args: [] }))).rejects.toThrow("Kiro has one account");
  await expect(store.save({ ...firstAccount("fx"), args: ["--yolo"] })).rejects.toThrow(
    "fx takes no arguments here",
  );
  await store.save({ ...firstAccount("fx"), enabled: true, binary: program });
  expect(store.ready({ kiro: true })).toMatchObject({ fx: true, kiro: false });
});

test("a folder the user named outlives the account", async () => {
  const store = open();
  const home = join(folder, "mine");
  const { id } = added(await store.save(work({ home })));
  await store.launch({ provider: "claude", account: id });
  await store.remove(id);
  expect(existsSync(home)).toBeTrue();
});

test("an account keeps its color until it is taken away", async () => {
  const store = open();
  const entry = added(await store.save(work({ env: [], color: "#ec4899" })));
  expect(added(open().entries()).color).toBe("#ec4899");
  expect(added(await store.save({ ...entry, color: undefined }))).not.toHaveProperty("color");
});

test("a refused save changes nothing and leaves no secret behind", async () => {
  const store = open();
  const entry = added(await store.save(work()));
  const before = JSON.stringify(store.entries());
  for (const input of [
    work(),
    work({ name: "Other", args: ["--dangerously-skip-permissions"] }),
    work({ name: "Other", env: [{ name: "A", secret: [...saved.keys()][0] }] }),
    { ...work({ name: "Other" }), id: "missing" },
    { ...entry, provider: "codex" },
    null,
  ])
    await expect(store.save(input)).rejects.toThrow();
  expect(JSON.stringify(store.entries())).toBe(before);
  expect(saved.size).toBe(1);
});

test("a turn runs on the thread's account, and a custom frontend sees no more than its name", async () => {
  const project = await fixture();
  const memory = new Map<string, SecretStore>();
  const options = {
    ...project,
    assets: resolve(import.meta.dir, "../../../../examples/frontend"),
    mcpSecrets: (key: string) => {
      if (!memory.has(key)) memory.set(key, memorySecrets());
      return memory.get(key)!;
    },
  };
  const host = startHost(options);
  const custom = startHost({ ...options, frontend: options.assets });
  const api = (target: typeof host, name: string, args: unknown) =>
    fetch(target.origin + "/api/" + name, {
      method: "POST",
      headers: {
        origin: target.origin,
        authorization: "Bearer " + new URL(target.url).hash.slice(1),
      },
      body: JSON.stringify(args),
    });
  try {
    const entry = added(await (await api(host, "saveAccount", [work()])).json());
    const info: Info = await (await api(host, "init", [])).json();
    expect(info.accounts?.find(({ id }) => id === entry.id)).toMatchObject({ installed: true });
    const job: Job = {
      id: "t1",
      workspace: info.projects[0].root,
      provider: "claude",
      account: entry.id,
      model: "",
      access: "approval-required",
      prompt: "hi",
      userText: "hi",
    };
    const text = await (await api(host, "run", job)).text();
    const events = text
      .trim()
      .split("\n")
      .map((line): WireEvent => JSON.parse(line));
    expect(events.at(-1)?.type).toBe("end");
    expect(text).toContain(entry.id);
    expect(text).not.toContain(SECRET);
    const turns = await (await api(host, "turns", [job.workspace, "t1"])).json();
    expect(turns[0].account).toBe(entry.id);

    const removed = await api(host, "run", { ...job, id: "t2", account: "gone" });
    expect([removed.status, await removed.text()]).toEqual([
      400,
      expect.stringContaining("was removed"),
    ]);
    expect((await api(custom, "saveAccount", [work({ name: "Second" })])).status).toBe(400);
    const seen: AccountEntry[] = await (await api(custom, "accounts", [])).json();
    expect(added(seen)).toMatchObject({ name: "Work", binary: "", env: [], home: "" });
  } finally {
    await Promise.all([host.close(), custom.close()]);
    await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
  }
});
