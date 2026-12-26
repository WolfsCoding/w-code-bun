import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { fixture } from "@w-code/testing/fixture";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { runAgentWith, type RunInput } from "@w-code/agents";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import type { McpServerEntry, McpServerInput } from "@w-code/mcp";
import type { WorktreeCatalog } from "@w-code/contracts";
import { startHost, type HostOptions } from "..";
import { mcpStore } from "./mcp";

const assets = resolve(import.meta.dir, "../../../../examples/frontend");
const SECRET = "Bearer s3cret-value";
const http = (extra: Partial<McpServerInput> = {}): McpServerInput => ({
  name: "tracker",
  transport: {
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [
      { name: "Authorization", set: SECRET },
      { name: "X-Team", value: "orbit" },
    ],
  },
  ...extra,
});
const stdio = (extra: Partial<McpServerInput> = {}): McpServerInput => ({
  name: "notes",
  transport: { type: "stdio", command: "notes-mcp", args: ["--fast"], env: [] },
  ...extra,
});

let db: Database;
let saved: Map<string, string>;
let secrets: (key: string) => SecretStore;
beforeEach(() => {
  db = new Database(":memory:");
  saved = new Map();
  secrets = (key) => ({
    get: async () => saved.get(key) ?? null,
    set: async (value) => void saved.set(key, value),
    delete: async () => void saved.delete(key),
  });
});
afterEach(() => db.close());
const open = () => mcpStore(db, secrets, (id) => ["a", "b"].includes(id));
const rows = () => JSON.stringify(db.query("SELECT * FROM mcpServers").all());

test("close cancels active and queued saves and rolls back a credential written after unlock", async () => {
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const erased = Promise.withResolvers<void>();
  const normal = secrets;
  let writes = 0;
  secrets = (key) => ({
    ...normal(key),
    async set(value) {
      if (++writes === 2) {
        waiting.resolve();
        await release.promise;
      }
      saved.set(key, value);
    },
    async delete() {
      const late = saved.get(key) === "late";
      saved.delete(key);
      if (late) erased.resolve();
    },
  });
  const store = open();
  const input = http();
  if (input.transport.type !== "http") throw Error("wrong fixture");
  input.transport.headers.push({ name: "X-Late", set: "late" });
  const active = store.save(input).catch((error: Error) => error.message);
  await waiting.promise;
  const queued = store.save(stdio()).catch((error: Error) => error.message);
  try {
    await store.close();
    expect(await active).toBe("The MCP store was closed.");
    expect(await queued).toBe("The MCP store was closed.");
    expect(rows()).toBe("[]");
    expect(saved.size).toBe(0);
    db.close();
    await expect(store.save(stdio())).rejects.toThrow("MCP store was closed");
  } finally {
    release.resolve();
  }
  await erased.promise;
  expect(saved.size).toBe(0);
}, 3000);

test("a secret goes to the credential store and never to the database or the page", async () => {
  const store = open();
  const [server] = await store.save(http());
  expect([...saved.values()]).toEqual([SECRET]);
  expect(rows()).toContain("tracker.example");
  for (const text of [rows(), JSON.stringify(store.entries())]) expect(text).not.toContain("s3cret");
  // Saved again as the page got it, the server keeps its secret.
  const { statuses: _, enabled: __, ...unchanged } = server;
  await store.save(unchanged);
  expect([...saved.values()]).toEqual([SECRET]);
  const turn = await store.forTurn("a", "claude", {});
  expect(turn?.servers[0].transport).toEqual({
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [
      { name: "Authorization", value: SECRET, sensitive: true },
      { name: "X-Team", value: "orbit", sensitive: false },
    ],
  });
});

test("close can interrupt a failed save waiting for credential cleanup", async () => {
  const deleting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const normal = secrets;
  secrets = (key) => ({
    ...normal(key),
    async delete() {
      deleting.resolve();
      await release.promise;
      saved.delete(key);
    },
  });
  const store = open();
  const input = http();
  if (input.transport.type !== "http") throw Error("wrong fixture");
  input.transport.headers.push({ name: "X-Missing", secret: "not-an-existing-key" });
  const failed = store.save(input).catch((error: Error) => error.message);
  try {
    await deleting.promise;
    await store.close();
    expect(await failed).toBe("The MCP store was closed.");
    expect(rows()).toBe("[]");
  } finally {
    release.resolve();
  }
}, 3000);

test("replacing or removing a secret deletes the old entry", async () => {
  const store = open();
  const [{ id }] = await store.save(http());
  await store.save({ ...http(), id, transport: { ...stdio().transport } });
  expect(saved.size).toBe(0);
  await store.save(http({ id }));
  await store.save(http({ id }));
  expect(saved.size).toBe(1);
  expect(await store.remove(id)).toEqual([]);
  expect(saved.size).toBe(0);
  await expect(store.enable(id, true)).rejects.toThrow("no longer exists");
});

test("a refused save changes nothing and leaves no secret behind", async () => {
  const store = open();
  const [first] = await store.save(http());
  const before = rows();
  const foreign = http({ name: "other" });
  if (foreign.transport.type === "http")
    foreign.transport.headers = [
      { name: "A", set: "another-secret" },
      // A key that belongs to a different server.
      { name: "B", secret: [...saved.keys()][0] },
    ];
  for (const input of [
    http(),
    foreign,
    stdio({ project: "elsewhere" }),
    stdio({ id: "missing" }),
    { name: "x" },
    null,
  ])
    await expect(store.save(input)).rejects.toThrow();
  expect(rows()).toBe(before);
  expect([...saved.values()]).toEqual([SECRET]);

  const keep = secrets;
  secrets = (key) => ({ ...keep(key), set: () => Promise.reject(Error("OS said " + SECRET)) });
  const failed = open().save(http({ id: first.id }));
  await expect(failed).rejects.toThrow("did not take Authorization");
  await expect(failed).rejects.not.toThrow("s3cret");
  expect(rows()).toBe(before);
});

test("a turn gets the servers that are on and belong to its project", async () => {
  const store = open();
  await store.save(stdio({ name: "everywhere" }));
  await store.save(stdio({ name: "only-a", project: "a" }));
  await store.save(stdio({ name: "only-b", project: "b" }));
  const names = async (project?: string) =>
    (await store.forTurn(project, "codex", {}))?.servers.map((server) => server.name);
  expect(await names("a")).toEqual(["everywhere", "only-a"]);
  expect(await names("b")).toEqual(["everywhere", "only-b"]);
  expect(await names()).toEqual(["everywhere"]);
  await store.enable(store.entries()[0].id, false);
  expect(await names("a")).toEqual(["only-a"]);
  expect(await names()).toBeUndefined();
  // Another process start reads the same list.
  expect(
    open()
      .entries()
      .map((server) => server.enabled),
  ).toEqual([false, true, true]);
});

test("a server whose value cannot be filled in is left out and says why", async () => {
  const store = open();
  await store.save(http());
  const env = [{ name: "KEY", value: "${NOTES_KEY}" }];
  await store.save(stdio({ transport: { type: "stdio", command: "a", args: [], env } }));
  saved.clear();
  expect(await store.forTurn("a", "claude", {})).toBeUndefined();
  const errors = store.entries().map(({ statuses }) => statuses[0]);
  expect(errors[0]).toMatchObject({ provider: "claude", state: "failed" });
  expect(errors[0].state === "failed" && errors[0].error).toContain("Authorization is gone");
  expect(errors[1].state === "failed" && errors[1].error).toContain("NOTES_KEY");
  // A value from the environment is treated as a secret.
  const turn = await store.forTurn("a", "claude", { NOTES_KEY: "from-env" });
  expect(turn?.servers[0].transport).toMatchObject({
    env: [{ name: "KEY", value: "from-env", sensitive: true }],
  });
});

test("a result belongs to the server the turn started with", async () => {
  const store = open();
  const [{ id }] = await store.save(stdio());
  const turn = (await store.forTurn("a", "claude", {}))!;
  turn.report([
    { name: "notes", state: "connected", tools: ["search"] },
    { name: "unknown", state: "failed", error: "x" },
  ]);
  expect(store.entries()[0].statuses).toMatchObject([
    { provider: "claude", state: "connected", tools: ["search"] },
  ]);
  await store.save(stdio({ id, name: "notes-two" }));
  turn.report([{ name: "notes", state: "failed", error: "late" }]);
  expect(store.entries()[0].statuses).toEqual([]);
});

test("a host can reopen its profile before an interrupted MCP credential write returns", async () => {
  const project = await fixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const cleaned = Promise.withResolvers<void>();
  const options: HostOptions = {
    ...project,
    assets,
    run: async () => {},
    mcpSecrets: (key) => ({
      ...secrets(key),
      async set(value) {
        entered.resolve();
        await release.promise;
        saved.set(key, value);
      },
      async delete() {
        if (saved.delete(key)) cleaned.resolve();
      },
    }),
  };
  const host = startHost(options);
  const api = (target: typeof host, method: string, args: unknown[]) =>
    fetch(target.origin + "/api/" + method, {
      method: "POST",
      headers: { origin: target.origin, authorization: "Bearer " + new URL(target.url).hash.slice(1) },
      body: JSON.stringify(args),
    });
  let reopened: typeof host | undefined;
  try {
    const request = api(host, "saveMcpServer", [http()]).then(
      (response) => response.text(),
      (error: Error) => error.message,
    );
    await Promise.race([
      entered.promise,
      request.then(() => {
        throw Error("Save ended before writing");
      }),
    ]);
    await host.close();
    reopened = startHost(options);
    release.resolve();
    await cleaned.promise;
    expect(await request).not.toContain("Database has closed");
    expect(await (await api(reopened, "mcpServers", [])).json()).toEqual([]);
    expect(saved.size).toBe(0);
  } finally {
    release.resolve();
    await host.close();
    await reopened?.close();
    await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
  }
}, 6000);

test("the host gives servers to turns that can use them, and only to the built-in workbench", async () => {
  const project = await fixture();
  const inputs: RunInput[] = [];
  const memory = new Map<string, SecretStore>();
  const options: HostOptions = {
    ...project,
    assets,
    mcpSecrets: (key) => {
      if (!memory.has(key)) memory.set(key, memorySecrets());
      return memory.get(key)!;
    },
    run: async (input, emit) => {
      inputs.push(input);
      input.mcp?.report([{ name: "tracker", state: "failed", error: "refused" }]);
      emit({ type: "text", value: "done" });
    },
  };
  const host = startHost(options);
  const custom = startHost({ ...options, frontend: assets });
  try {
    const api = (target: typeof host, name: string, args: unknown) =>
      fetch(target.origin + "/api/" + name, {
        method: "POST",
        headers: {
          origin: target.origin,
          authorization: "Bearer " + new URL(target.url).hash.slice(1),
        },
        body: JSON.stringify(args),
      });
    const { projects } = await (await api(host, "init", [])).json();
    const turn = async (id: string, access: string, target = host) =>
      (
        await api(target, "run", {
          workspace: projects[0].root,
          id,
          provider: "claude",
          access,
          prompt: "hi",
        })
      ).text();
    await turn("t1", "full-access");
    expect(inputs[0].mcp?.servers.map((server) => server.name)).toEqual(["w-code"]);

    const text = await (await api(host, "saveMcpServer", [http()])).text();
    expect(text).not.toContain("s3cret");
    const journal = [await turn("t2", "approval-required"), await turn("t3", "read-only")].join();
    expect(inputs[1].mcp?.servers.map((server) => server.name)).toEqual(["w-code", "tracker"]);
    expect(inputs[2]).not.toHaveProperty("mcp");
    await turn("t4", "full-access", custom);
    expect(inputs[3]).not.toHaveProperty("mcp");
    expect(journal).toContain("done");
    expect(journal).not.toContain("refused");
    const listed: McpServerEntry[] = await (await api(host, "mcpServers", [])).json();
    expect(listed[0].statuses).toMatchObject([{ state: "failed", error: "refused" }]);

    for (const [name, args] of [
      ["mcpServers", []],
      ["saveMcpServer", [stdio()]],
      ["removeMcpServer", [listed[0].id]],
    ] as const)
      expect((await api(custom, name, args)).status).toBe(400);
  } finally {
    await Promise.all([host.close(), custom.close()]);
    const file = await Bun.file(join(project.profile, "state.sqlite")).bytes();
    expect(Buffer.from(file).includes("s3cret")).toBeFalse();
    await rm(project.profile, { recursive: true, force: true });
  }
});

test("a thread working in a worktree that is also open as a project gets its own project's servers", async () => {
  const project = await worktreeFixture();
  const root = await realpath(project.root);
  const inputs: RunInput[] = [];
  const host = startHost({
    root,
    database: project.database,
    assets,
    mcpSecrets: () => memorySecrets(),
    run: async (input) => void inputs.push(input),
  });
  try {
    const call = async (name: string, args: unknown) =>
      (
        await fetch(host.origin + "/api/" + name, {
          method: "POST",
          headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
          body: JSON.stringify(args),
        })
      ).text();
    const { path }: WorktreeCatalog["trees"][number] = JSON.parse(
      await call("worktrees", [root]),
    ).trees.find((tree: WorktreeCatalog["trees"][number]) => tree.path !== root);
    const tree = JSON.parse(await call("openWorktree", [root, { kind: "open", path }])).root;
    await call("addProject", [tree]);
    await call("saveMcpServer", [stdio({ name: "of-project", project: root })]);
    await call("saveMcpServer", [stdio({ name: "of-tree", project: tree })]);
    const servers = async (id: string, thread: string) => {
      const job = { workspace: tree, project: thread, id, provider: "claude", prompt: "hi" };
      await call("run", { ...job, access: "full-access" });
      return inputs.at(-1)!.mcp?.servers.map((server) => server.name);
    };
    expect(await servers("t1", root)).toEqual(["w-code", "of-project"]);
    expect(await servers("t2", tree)).toEqual(["w-code", "of-tree"]);
  } finally {
    await host.close();
    await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("a closing host deletes the configuration of a turn Claude has not yet read it for", async () => {
  const project = await fixture();
  const memory = new Map<string, SecretStore>();
  // A CLI that has started and says nothing about its servers.
  const cli = join(project.profile, "starting-cli.ts");
  const thinking = { type: "content_block_start", content_block: { type: "thinking" } };
  await Bun.write(
    cli,
    `console.log(${JSON.stringify(JSON.stringify({ type: "stream_event", event: thinking }))});
     setInterval(() => {}, 1000);`,
  );
  const host = startHost({
    ...project,
    assets,
    mcpSecrets: (key) => {
      if (!memory.has(key)) memory.set(key, memorySecrets());
      return memory.get(key)!;
    },
    run: (input, emit) => runAgentWith(input, emit, [process.execPath, cli]),
  });
  const api = (name: string, args: unknown) =>
    fetch(host.origin + "/api/" + name, {
      method: "POST",
      headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
      body: JSON.stringify(args),
    });
  const folders = () =>
    readdirSync(tmpdir()).filter((name) => name.startsWith(`wcb-mcp-${process.pid}-`));
  let closed: Promise<void> | undefined;
  try {
    const { projects } = await (await api("init", [])).json();
    await api("saveMcpServer", [http()]);
    const job = { workspace: projects[0].root, id: "t1", provider: "claude", prompt: "hi" };
    const turn = await api("run", { ...job, access: "approval-required" });
    let events = "";
    for await (const chunk of turn.body!) {
      events += new TextDecoder().decode(chunk);
      if (events.includes('"reasoning"')) break;
    }
    expect(folders()).toHaveLength(1);
    closed = host.close();
    expect(folders()).toEqual([]);
  } finally {
    await (closed ?? host.close());
    await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
  }
});
