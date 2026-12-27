import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { link, mkdir, realpath, rename, rm, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import type { Info, Thread, WorktreeCatalog } from "@w-code/contracts";
import type { CleanupReport, RemovedWorktree, WorktreeLoss } from "@w-code/contracts/worktree";
import { startHost, type HostOptions } from "..";

const assets = resolve(import.meta.dir, "../../../../examples/frontend");
const day = 86_400_000;
// Each test runs dozens of Git commands.
setDefaultTimeout(20_000);
type Host = ReturnType<typeof startHost>;
let project: Awaited<ReturnType<typeof worktreeFixture>>;
let root: string;
let host: Host;
let now: number;
let timers: { at: number; run: () => void }[];
const clock = {
  now: () => now,
  zone: () => "UTC",
  after(ms: number, run: () => void) {
    const timer = { at: now + ms, run };
    timers.push(timer);
    return () => void (timers = timers.filter((item) => item !== timer));
  },
};
function start(options: Partial<HostOptions> = {}) {
  return startHost({
    root,
    database: project.database,
    assets,
    clock,
    run: async () => {},
    ...options,
  });
}
beforeEach(async () => {
  project = await worktreeFixture();
  root = await realpath(project.root);
  now = Date.now();
  timers = [];
  host = start();
});
afterEach(async () => {
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
});

const token = () => new URL(host.url).hash.slice(1);
const post = (method: string, body: unknown) =>
  fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + token() },
    body: JSON.stringify(body),
  });
async function call<T>(method: string, ...args: unknown[]) {
  const response = await post(method, args);
  if (!response.ok) throw Error(await response.text());
  return (await response.json()) as T;
}
async function create(branch: string) {
  const { bases } = await call<WorktreeCatalog>("worktrees", root);
  const base = bases.find((item) => item.ref === "release")!;
  return (await call<{ root: string }>("openWorktree", root, { kind: "create", branch, ...base })).root;
}
const loss = (path: string) => call<WorktreeLoss>("worktreeLoss", root, path);
const remove = async (path: string, options = {}) =>
  call<{ removed: RemovedWorktree; warning?: string }>("removeWorktree", root, path, {
    fingerprint: (await loss(path)).fingerprint,
    ...options,
  });
/** Saves threads as the workbench does. The first one is the open one. */
async function save(...threads: Partial<Thread>[]) {
  const info = await call<Info>("init");
  const saved = threads.map((thread, index) => ({
    ...info.state.threads[0],
    id: "thread-" + index,
    project: root,
    updated: now,
    settled: false,
    pinned: false,
    draft: "",
    queue: [],
    messages: [],
    ...thread,
  }));
  const state = { ...info.state, threads: saved, current: "thread-0" };
  await call(
    "persist",
    state,
    info.projects.map((item) => item.id),
  );
}
const settings = (patch: object) => call("preferences", "device", patch);

test("only a worktree this app made can be removed, and its thread can bring it back", async () => {
  const path = await create("w/tags");
  const { trees } = await call<WorktreeCatalog>("worktrees", root);
  expect(trees.filter((tree) => tree.created).map((tree) => tree.path)).toEqual([path]);
  for (const other of [root, join(await realpath(project.profile), "Activity feed")]) {
    await expect(loss(other)).rejects.toThrow("did not create this folder");
    await expect(call("removeWorktree", root, other, { fingerprint: "" })).rejects.toThrow(
      "did not create this folder",
    );
  }
  await expect(call("removeWorktree", root, path, { fingerprint: "stale" })).rejects.toThrow(
    "has changed since you reviewed it",
  );
  expect(await remove(path)).toEqual({ removed: { root: path, project: root, branch: "w/tags" } });
  expect(existsSync(path)).toBeFalse();
  await expect(call("read", path, "README.md")).rejects.toThrow("This worktree was removed.");
  expect(await call<RemovedWorktree[]>("removedWorktrees")).toMatchObject([{ root: path }]);

  expect(await call<{ root: string }>("restoreWorktree", root, path)).toEqual({ root: path });
  expect(await call("git", path)).toMatchObject({ branch: "w/tags" });
  expect(await call<RemovedWorktree[]>("removedWorktrees")).toEqual([]);
  expect((await loss(path)).blocked).toBeUndefined();
});

test("a folder put where a worktree was is not taken for it", async () => {
  const path = await create("w/tags");
  await rename(path, path + "-kept");
  await mkdir(path);
  await Bun.write(join(path, "mine.txt"), "mine");
  await expect(call("removeWorktree", root, path, { fingerprint: "" })).rejects.toThrow(
    "did not create this folder",
  );
  expect(existsSync(join(path, "mine.txt"))).toBeTrue();
});

test("a worktree an agent works in, or was given as a folder, stays", async () => {
  await host.close();
  let end = () => {};
  let begun = () => {};
  host = start({
    run: () =>
      new Promise<void>((resolve) => {
        end = resolve;
        begun();
      }),
  });
  const path = await create("w/tags");
  const { fingerprint } = await loss(path);
  for (const [workspace, folders] of [
    [path, undefined],
    [root, [join(path, "src")]],
  ]) {
    const working = new Promise<void>((resolve) => (begun = resolve));
    const job = { id: "job", provider: "codex", prompt: "go", access: "read-only", workspace, folders };
    const turn = post("run", { ...job, turnId: crypto.randomUUID(), userText: "go" });
    await working;
    expect((await loss(path)).blocked).toContain("An agent is working in it");
    await expect(call("removeWorktree", root, path, { fingerprint })).rejects.toThrow();
    expect(existsSync(path)).toBeTrue();
    end();
    await (await turn).text();
  }
  expect((await loss(path)).blocked).toBeUndefined();
});

test("a worktree with an open terminal or a project of its own stays", async () => {
  await host.close();
  host = start({ terminal: true });
  const path = await create("w/tags");
  const socket = new WebSocket(host.origin.replace("http", "ws") + "/api/terminal", {
    headers: { origin: host.origin },
  } as unknown as string[]);
  await new Promise((resolve) => (socket.onopen = resolve));
  const output = new Promise((resolve) => (socket.onmessage = resolve));
  const { terminalProfiles } = await call<Info>("init");
  socket.send(
    JSON.stringify({
      type: "open",
      token: token(),
      id: "shell",
      thread: "thread",
      profile: terminalProfiles![0],
      cwd: path,
      cols: 80,
      rows: 24,
    }),
  );
  await output;
  expect((await loss(path)).blocked).toContain("A terminal is open in it");
  await expect(remove(path)).rejects.toThrow("A terminal is open in it");
  const closed = new Promise((resolve) => (socket.onclose = resolve));
  socket.close();
  await closed;
  // The shell outlives its page.
  await expect(remove(path)).rejects.toThrow("A terminal is open in it");
  await call("endTerminal", "shell");

  await call("addProject", path);
  expect((await loss(path)).blocked).toContain("project of its own");
  await call("removeProject", path);
  expect(existsSync(path)).toBeTrue();
});

test("unsaved editor text is part of what would be lost", async () => {
  const path = await create("w/tags");
  const { fingerprint } = await loss(path);
  const info = await call<Info>("init");
  const recovery = { [path]: { "README.md": { text: "unsaved", saved: "", version: "0" } } };
  await call(
    "persist",
    { ...info.state, recovery },
    info.projects.map((item) => item.id),
  );
  expect((await loss(path)).unsaved).toEqual(["README.md"]);
  await expect(call("removeWorktree", root, path, { fingerprint })).rejects.toThrow("has changed");
});

test("cleanup is off by default and then removes only what a rule picks and nothing is lost from", async () => {
  const [old, dirty, ignored, open, pinned, queued, fresh] = [
    await create("w/old"),
    await create("w/dirty"),
    await create("w/ignored"),
    await create("w/open"),
    await create("w/pinned"),
    await create("w/queued"),
    await create("w/fresh"),
  ];
  await Bun.write(join(dirty, "draft.md"), "draft");
  // The exclude file is shared by every worktree and is not a change in any of them.
  await Bun.write(join(root, ".git", "info", "exclude"), "node_modules/\n.env\n");
  const outside = join(project.profile, "store");
  await Bun.write(join(outside, "index.js"), "shared");
  await mkdir(join(ignored, "node_modules"));
  await symlink(outside, join(ignored, "node_modules", "store"), "junction");
  await Bun.write(join(ignored, ".env"), "KEY=1");
  await save(
    { worktree: open },
    { worktree: old },
    { worktree: pinned, pinned: true },
    { worktree: queued, draft: "Next" },
    { worktree: fresh, updated: now + 30 * day },
  );
  const all = [old, dirty, ignored, open, pinned, queued, fresh];
  now += 40 * day;
  expect(await call<CleanupReport>("cleanWorktrees", true)).toMatchObject({ removed: [], kept: [] });
  expect(all.every((path) => existsSync(path))).toBeTrue();

  await settings({ worktreeCleanup: true, worktreeCleanupDays: 0, worktreeCleanupSettledDays: 0 });
  expect((await call<CleanupReport>("cleanWorktrees", true)).removed).toEqual([]);
  await settings({ worktreeCleanupDays: 30 });
  const report = await call<CleanupReport>("cleanWorktrees", true);
  expect(report.removed).toEqual([{ root: old, project: root, branch: "w/old" }]);
  expect(Object.fromEntries(report.kept.map(({ branch, reason }) => [branch, reason]))).toEqual({
    "w/dirty": "Has 1 untracked file",
    "w/ignored": "Has 1 ignored file or folder",
    "w/open": "Its thread is open",
    "w/pinned": "A pinned thread works in it",
    "w/queued": "A thread has an unsent message",
    "w/fresh": "No rule applies yet",
  });
  expect(all.map((path) => existsSync(path))).toEqual([false, true, true, true, true, true, true]);
  expect(project.git("branch", "--list", "w/old")).toContain("w/old");
  expect(existsSync(join(outside, "index.js"))).toBeTrue();
  expect(await call<CleanupReport>("cleanWorktrees")).toEqual(report);
});

test("installed packages keep no worktree, and go from one that stays for something else", async () => {
  const [clean, kept, shared, recent] = [
    await create("w/clean"),
    await create("w/kept"),
    await create("w/shared"),
    await create("w/recent"),
  ];
  await Bun.write(join(root, ".git", "info", "exclude"), "node_modules/\nbuild/\n");
  const outside = join(project.profile, "store");
  await Bun.write(join(outside, "index.js"), "shared");
  const large = new Uint8Array(51 * 1024 * 1024);
  await Bun.write(join(outside, "large.bin"), large);
  for (const path of [clean, kept, recent]) {
    await Bun.write(join(path, "packages/web/node_modules/large/index.bin"), large);
    await symlink(outside, join(path, "packages/web/node_modules/store"), "junction");
  }
  await mkdir(join(shared, "node_modules"));
  await link(join(outside, "large.bin"), join(shared, "node_modules", "large.bin"));
  for (const path of [kept, shared, recent]) {
    await Bun.write(join(path, "draft.md"), "draft");
    await Bun.write(join(path, "build/out.js"), "built");
  }
  now += 8 * day;
  await save(
    {},
    ...[clean, kept, shared].map((worktree) => ({ worktree, settled: true, settledAt: 0, updated: 0 })),
    { worktree: recent, settled: true, settledAt: 0 },
  );
  await settings({ worktreeCleanup: true });
  const report = await call<CleanupReport>("cleanWorktrees", true);
  expect(report.removed.map(({ branch }) => branch)).toEqual(["w/clean"]);
  const has = "Has 1 untracked file, 1 ignored file or folder";
  expect(Object.fromEntries(report.kept.map(({ branch, reason }) => [branch, reason]))).toEqual({
    "w/kept": has + ". Its installed packages were deleted, 51.0 MB",
    "w/shared": has,
    "w/recent": has,
  });
  expect(existsSync(clean)).toBeFalse();
  expect(existsSync(join(kept, "packages/web/node_modules"))).toBeFalse();
  expect(existsSync(kept + ".packages")).toBeFalse();
  expect(existsSync(join(kept, "draft.md"))).toBeTrue();
  expect(existsSync(join(kept, "build/out.js"))).toBeTrue();
  expect(existsSync(join(shared, "node_modules/large.bin"))).toBeTrue();
  expect(existsSync(join(recent, "packages/web/node_modules/large/index.bin"))).toBeTrue();
  expect(existsSync(join(outside, "index.js"))).toBeTrue();
});

test("a worktree can be removed when the disk has no room for a note about it", async () => {
  const path = await create("w/tags");
  const { fingerprint } = await loss(path);
  const run = Database.prototype.run;
  const full = spyOn(Database.prototype, "run").mockImplementation(function (
    this: Database,
    ...args: Parameters<typeof run>
  ) {
    if (existsSync(path) && String(args[0]).includes("SET aside=?"))
      throw Object.assign(Error("database or disk is full"), { code: "SQLITE_FULL" });
    return run.apply(this, args);
  });
  try {
    await call("removeWorktree", root, path, { fingerprint });
  } finally {
    full.mockRestore();
  }
  expect(existsSync(path)).toBeFalse();
  expect(await call<RemovedWorktree[]>("removedWorktrees")).toMatchObject([{ root: path }]);
});

test("settled threads and merged pull requests pick a worktree by their own rules", async () => {
  const [settled, merged, waiting] = [
    await create("w/settled"),
    await create("w/merged"),
    await create("w/waiting"),
  ];
  const pull = (head: string, state: "merged" | "open") => ({
    pullRequests: [
      { repository: "orbit/orbit", number: 1, title: "", state, draft: false, url: "", head },
    ],
  });
  await save(
    {},
    { worktree: settled, settled: true, settledAt: now },
    { worktree: merged, ...pull("w/merged", "merged") },
    { worktree: waiting, ...pull("w/waiting", "open") },
  );
  now += 8 * day;
  await settings({ worktreeCleanup: true, worktreeCleanupMerged: false });
  const run = async () => {
    const { removed } = await call<CleanupReport>("cleanWorktrees", true);
    return removed.map((item) => item.branch);
  };
  expect(await run()).toEqual(["w/settled"]);
  await settings({ worktreeCleanupMerged: true });
  expect(await run()).toEqual(["w/merged"]);
  expect(existsSync(waiting)).toBeTrue();
});

test("deletion requires the last thread to be gone and respects project cleanup mode", async () => {
  const unused = await create("w/no-thread");
  const shared = await create("w/shared");
  const archived = await create("w/archived");
  await save({}, { worktree: shared }, { worktree: shared }, { worktree: archived, archivedAt: now });
  await settings({ worktreeOnDelete: true });
  await save({}, { worktree: shared });
  expect(timers.some(({ at }) => at === now + 1000)).toBeTrue();
  const run = async () =>
    (await call<CleanupReport>("cleanWorktrees", true)).removed.map((item) => item.root);
  expect(await run()).toEqual([archived]);
  await call("preferences", "project", { worktreeCleanup: "off" }, root);
  await save({});
  expect(await run()).toEqual([]);
  await call("preferences", "project", { worktreeCleanup: "custom", worktreeOnDelete: true }, root);
  await settings({ worktreeOnDelete: false });
  await save({}, { worktree: shared });
  await save({});
  expect(await run()).toEqual([shared]);
  expect(existsSync(unused)).toBeTrue();
});

test("unchanged requires a finished thread and both Git rules require integration", async () => {
  const done = await create("w/done");
  const active = await create("w/active");
  const ahead = await create("w/ahead");
  await Bun.write(join(ahead, "unmerged.txt"), "Work only on this branch");
  project.git("-C", ahead, "add", "unmerged.txt");
  project.git("-C", ahead, "commit", "-m", "Unmerged work");
  const pull = {
    repository: "orbit/orbit",
    number: 2,
    title: "",
    state: "merged" as const,
    draft: false,
    url: "",
    head: "w/ahead",
  };
  await save(
    {},
    { worktree: done, archivedAt: now },
    { worktree: active },
    { worktree: ahead, settled: true, pullRequests: [pull] },
  );
  await settings({ worktreeUnchanged: true, worktreeOnMerge: true });
  const run = async () =>
    (await call<CleanupReport>("cleanWorktrees", true)).removed.map((item) => item.root);
  expect(await run()).toEqual([done]);
  expect(existsSync(active)).toBeTrue();
  expect(existsSync(ahead)).toBeTrue();
  project.git("merge", "--no-edit", "w/ahead");
  await settings({ worktreeUnchanged: false });
  expect(await run()).toEqual([ahead]);
});

test("unchanged waits for equivalent patches on the remote default branch", async () => {
  const path = await create("w/rebased");
  const remote = join(project.profile, "origin.git");
  project.git("clone", "--bare", "--quiet", root, remote);
  project.git("remote", "add", "origin", remote);
  await Bun.write(join(path, "change.txt"), "A new file");
  project.git("-C", path, "add", "change.txt");
  project.git("-C", path, "commit", "-m", "New file");
  project.git("cherry-pick", "w/rebased");
  await save({}, { worktree: path, settled: true });
  await settings({ worktreeUnchanged: true });
  const run = async () =>
    (await call<CleanupReport>("cleanWorktrees", true)).removed.map((item) => item.root);
  expect(await run()).toEqual([]);
  project.git("push", "origin", "main");
  expect(await run()).toEqual([path]);
});

test("zero settled days and file protection distinguish ignored, untracked and edited files", async () => {
  const ignored = await create("w/ignored");
  const untracked = await create("w/untracked");
  const edited = await create("w/edited");
  await Bun.write(join(root, ".git", "info", "exclude"), ".env\n");
  await Bun.write(join(ignored, ".env"), "LOCAL=1");
  await Bun.write(join(untracked, "draft.md"), "unsaved");
  await Bun.write(join(edited, "README.md"), "changed");
  await save(
    {},
    ...[ignored, untracked, edited].map((worktree) => ({ worktree, settled: true, settledAt: now })),
  );
  const run = async () =>
    (await call<CleanupReport>("cleanWorktrees", true)).removed.map((item) => item.root);
  await settings({ worktreeSettledAfterDays: 0, worktreeKeepWhen: "any-local-files" });
  expect(await run()).toEqual([]);
  await settings({ worktreeKeepWhen: "uncommitted-changes" });
  expect(await run()).toEqual([ignored]);
  await settings({ worktreeKeepWhen: "tracked-changes" });
  expect(await run()).toEqual([untracked]);
  expect(existsSync(edited)).toBeTrue();
});

test("kept worktrees only lose tagged ignored caches under the less restrictive rules", async () => {
  const path = await create("w/cache");
  await Bun.write(join(root, ".git", "info", "exclude"), "target/\nbuild/\n");
  await Bun.write(join(path, "README.md"), "edited");
  await Bun.write(join(path, "target/CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55\n");
  await Bun.write(join(path, "target/out.bin"), new Uint8Array(51 * 1024 * 1024));
  await Bun.write(join(path, "build/notes"), "keep");
  await save({}, { worktree: path, settled: true, settledAt: now });
  now += 2 * day;
  await settings({ worktreeSettledAfterDays: 1, worktreeKeepWhen: "any-local-files" });
  await call("cleanWorktrees", true);
  expect(existsSync(join(path, "target/out.bin"))).toBeTrue();
  await settings({ worktreeKeepWhen: "uncommitted-changes" });
  await call("cleanWorktrees", true);
  expect(existsSync(join(path, "target"))).toBeFalse();
  expect(existsSync(join(path, "build/notes"))).toBeTrue();
  expect(existsSync(join(path, "README.md"))).toBeTrue();
});

test("a removal the app did not finish is settled at the next start", async () => {
  const path = await create("w/tags");
  await Bun.write(join(path, "draft.md"), "draft");
  await host.close();
  const aside = path + ".removing-1";
  await rename(path, aside);
  const db = new Database(project.database);
  db.run("UPDATE createdWorktrees SET aside=?", [aside]);
  db.close();
  host = start();
  // The first timer waits for the recovery, and its end sets the next one.
  const next = new Promise<void>((resolve) => {
    const { after } = clock;
    clock.after = (ms, run) => {
      if (ms === 3_600_000) {
        clock.after = after;
        resolve();
      }
      return after(ms, run);
    };
  });
  timers.find((timer) => timer.at === now + 60_000)!.run();
  await next;
  expect(await Bun.file(join(path, "draft.md")).text()).toBe("draft");
  expect((await loss(path)).untracked).toEqual(["draft.md"]);
});
