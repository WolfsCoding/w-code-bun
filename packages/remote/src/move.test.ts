import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { startHost, type HostOptions } from "@w-code/server";
import type { Info, Methods, State, Thread } from "@w-code/contracts";
import type { AccessReply, MachineReply, MovePlace, MoveThread } from "./types";

// Dozens of Git processes each, which Windows starts slowly next to other tests.
setDefaultTimeout(30_000);

// Two hosts on loopback stand for two machines, each with a clone of the same repository.
let folder = "";
let here: Awaited<ReturnType<typeof machine>>;
let there: Awaited<ReturnType<typeof machine>>;
let away = "";
let hold: Promise<void> | undefined;

function git(root: string, ...args: string[]) {
  const result = Bun.spawnSync(
    ["git", "-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args],
    { cwd: root },
  );
  if (!result.success) throw Error(result.stderr.toString());
  return result.stdout.toString().trim();
}
async function post(url: string, token: string, args: unknown, origin?: string) {
  const response = await fetch(url, {
    method: "POST",
    headers: { authorization: "Bearer " + token, ...(origin ? { origin } : {}) },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw Error((await response.text()) || String(response.status));
  return response;
}
async function machine(name: string, root: string) {
  const secrets = new Map<string, SecretStore>();
  const prompts: string[] = [];
  const profile = join(folder, name);
  mkdirSync(profile);
  await Bun.write(join(folder, "web/index.html"), "<title>W</title>");
  const run: HostOptions["run"] = async ({ prompt }, emit) => {
    prompts.push(prompt);
    // The first event sends the reply's headers.
    emit({ type: "text", value: "Done" });
    await hold;
  };
  const host = startHost({
    root,
    assets: join(folder, "web"),
    database: join(profile, "state.sqlite"),
    run,
    remote: {
      profile,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
      machineSecrets(id) {
        if (!secrets.has(id)) secrets.set(id, memorySecrets());
        return secrets.get(id)!;
      },
    },
  });
  const token = new URL(host.url).hash.slice(1);
  const call = async <M extends keyof Methods>(method: M, ...args: Parameters<Methods[M]>) =>
    (await post(host.origin + "/api/" + method, token, args, host.origin)).json() as Promise<
      Awaited<ReturnType<Methods[M]>>
    >;
  const start = (body: object) => post(host.origin + "/api/run", token, body, host.origin);
  return { host, root, call, start, prompts, secrets };
}
const threadsOf = async (it: typeof here) => ((await it.call("init")) as Info).state.threads;
const find = async (it: typeof here, id: string) =>
  (await threadsOf(it)).find((thread) => thread.id === id)!;

const thread: Partial<Thread> = {
  id: "t1",
  title: "Tag search",
  provider: "claude",
  model: "opus",
  access: "approval-required",
  sessionId: "session-of-here",
  resumeSessionAt: "message-of-here",
  settled: false,
  pinned: true,
  updated: 5,
  tabs: ["a.txt"],
  active: "a.txt",
  draft: "unsent words",
  queue: [{ id: "q", text: "queued words" }],
  folders: ["C:/private/folder"],
  messages: [
    { role: "user", text: "Add tags", turnId: "one" },
    { role: "assistant", text: "Added", turnId: "one", finishedAt: 4 },
  ],
};
async function save(it: typeof here, changes: Partial<Thread> = {}, state: Partial<State> = {}) {
  const info = (await it.call("init")) as Info;
  const project = info.projects.find((project) => project.root === it.root)!.id;
  const threads = [{ ...thread, project, ...changes } as Thread];
  await it.call("persist", { ...info.state, ...state, threads }, [project]);
}

beforeEach(async () => {
  hold = undefined;
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), "wcb-move-")));
  const root = join(folder, "orbit");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  await Bun.write(join(root, "a.txt"), "one\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "first");
  mkdirSync(join(folder, "clones"));
  const clone = join(folder, "clones/orbit");
  git(folder, "clone", "-q", root, clone);
  here = await machine("here", root);
  there = await machine("there", clone);
  const access = (it: typeof there, ...args: Parameters<Methods["access"]>) =>
    it.call("access", ...args) as Promise<AccessReply>;
  await access(there, { type: "network", mode: "lan" });
  const { code } = await access(there, { type: "code" });
  const link = code!.links[0].url;
  const { machines } = (await here.call("machines", { type: "add", link })) as MachineReply;
  away = machines[0].id;
  await save(here);
});
afterEach(async () => {
  await Promise.all([here.host.close(), there.host.close()]);
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("a thread goes on elsewhere with its conversation and files, and is read-only here", async () => {
  await Bun.write(join(here.root, "a.txt"), "changed\n");
  await Bun.write(join(here.root, "new.txt"), "new\n");
  await Bun.write(join(here.root, ".env"), "TOKEN=1\n");
  const movedTo = await here.call("moveThread", "t1", away);
  expect(movedTo).toMatchObject({ project: "orbit", branch: "main-moved", left: [".env"] });

  const [arrived] = await threadsOf(there);
  expect(arrived).toMatchObject({
    title: "Tag search",
    model: "opus",
    access: "approval-required",
    messages: thread.messages,
    draft: "",
    pinned: false,
  });
  for (const key of ["sessionId", "resumeSessionAt", "queue", "folders", "movedTo"] as const)
    expect(arrived[key]).toBeUndefined();
  expect(JSON.stringify(arrived)).not.toContain("of-here");
  expect(git(arrived.worktree!, "status", "--porcelain")).toBe("M a.txt\n?? new.txt");
  expect(git(there.root, "status", "--porcelain")).toBe("");

  // The other host runs it in the new worktree, and this one does not run it any more.
  const job = { id: arrived.id, provider: "claude", prompt: "Go on", access: "approval-required" };
  await (await there.start({ ...job, workspace: arrived.worktree })).text();
  expect(there.prompts).toEqual(["Go on"]);
  expect((await find(here, "t1")).movedTo).toEqual(movedTo);
  await expect(here.start({ ...job, id: "t1", workspace: here.root })).rejects.toThrow("moved");
  await expect(here.call("moveThread", "t1", away)).rejects.toThrow("already moved");
  expect(here.prompts).toEqual([]);
});

test("a repeated move finds the thread that is there, and one that went on is a new one", async () => {
  await here.call("moveThread", "t1", away);
  // As if the answer had been lost.
  await save(here);
  const again = await here.call("moveThread", "t1", away);
  expect(again.branch).toBe("main-moved");
  expect(await threadsOf(there)).toHaveLength(1);
  await save(here, { messages: [...thread.messages!, { role: "user", text: "More", turnId: "two" }] });
  expect((await here.call("moveThread", "t1", away)).branch).toBe("main-moved-2");
  expect(await threadsOf(there)).toHaveLength(2);
});

test("a failed move leaves the thread here as it was", async () => {
  const [before] = await threadsOf(here);
  await rm(there.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  await expect(here.call("moveThread", "t1", away)).rejects.toThrow("no project with these commits");
  await save(
    here,
    {},
    { recovery: { [here.root]: { "a.txt": { text: "x", saved: "y", version: "1" } } } },
  );
  await expect(here.call("moveThread", "t1", away)).rejects.toThrow("Save your open files");
  await save(here, {}, { recovery: {} });
  const { devices } = (await there.call("access", { type: "snapshot" })) as AccessReply;
  await there.call("access", { type: "revoke", id: devices[0].id });
  await expect(here.call("moveThread", "t1", away)).rejects.toThrow();
  expect(await threadsOf(there)).toEqual([]);
  expect(await threadsOf(here)).toEqual([before]);
  await expect(here.call("moveThread", "t1", "nobody")).rejects.toThrow("not in the list");
});

test("a running thread stays", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  hold = promise;
  const body = { id: "t1", provider: "claude", prompt: "Go", access: "approval-required" };
  const running = await here.start({ ...body, workspace: here.root });
  await expect(here.call("moveThread", "t1", away)).rejects.toThrow("Stop this thread");
  resolve();
  await running.text();
});

test("a folder without Git sends its conversation only", async () => {
  await rm(join(here.root, ".git"), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const movedTo = await here.call("moveThread", "t1", away);
  expect(movedTo).toEqual({ label: expect.any(String), project: "No project" });
  const [arrived] = await threadsOf(there);
  expect(arrived.messages).toEqual(thread.messages!);
  expect(dirname(arrived.worktree!)).toEndWith("scratch");
});

test("a paired device may bring a thread, and never send one away", async () => {
  const token = (await here.secrets.get(away)!.get())!;
  const machines = (await here.call("machines", { type: "list" })) as MachineReply;
  const gateway = machines.machines[0].target;
  const ask = (method: string, ...args: unknown[]) => post(gateway + "/api/" + method, token, args);
  await expect(ask("moveThread", "t1", away)).rejects.toThrow("Only W Code on that computer");

  const place: MovePlace = await (
    await ask("offerThread", { commits: [git(here.root, "rev-parse", "HEAD")], name: "orbit" })
  ).json();
  const move: MoveThread = { id: "moved-" + "0".repeat(32), project: place.project, thread };
  const pack = Buffer.from("PACK not one").toString("base64");
  const bad: [string, Partial<MoveThread>][] = [
    ["Invalid move", { id: "t1" }],
    ["Unknown project", { project: folder }],
    ["Invalid thread", { thread: { ...thread, messages: "all" as never } }],
    ["Invalid thread", { thread: { ...thread, provider: "sh" as never } }],
    ["Invalid move", { checkout: { branch: "x", work: "--exec=calc", pack } }],
    ["", { checkout: { branch: "x", work: "a".repeat(40), pack } }],
  ];
  for (const [message, change] of bad)
    await expect(ask("receiveThread", { ...move, ...change })).rejects.toThrow(message);
  expect(await threadsOf(there)).toEqual([]);
  expect(existsSync(join(folder, "clones/orbit.wc-worktrees"))).toBe(false);
  // Two at once are one thread, and a path the sender names is not used.
  const sent = { ...move, thread: { ...thread, worktree: folder, movedTo: { label: "x" } } };
  await Promise.all([ask("receiveThread", sent), ask("receiveThread", sent)]);
  const threads = await threadsOf(there);
  expect(threads).toHaveLength(1);
  expect(threads[0].worktree).toBeUndefined();
  expect(threads[0].movedTo).toBeUndefined();
});
