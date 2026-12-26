import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { mkdir, realpath, rename, rm, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { watchFrontend } from "@w-code/desktop/frontendReload";
import { startHost } from "..";
import { resolveWorktree, worktrees, worktreeStart } from "@w-code/workspace/worktrees";
import type { Info, Thread, WorktreeCatalog } from "@w-code/contracts";

const assets = resolve(import.meta.dir, "../../../../examples/frontend");
let project: Awaited<ReturnType<typeof worktreeFixture>>;
let root: string;
beforeEach(async () => {
  project = await worktreeFixture();
  root = await realpath(project.root);
});
afterEach(async () => {
  await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
});

type Host = ReturnType<typeof startHost>;
function api(host: Host, method: string, body: unknown = []) {
  return fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(body),
  });
}
async function call<T>(host: Host, method: string, body: unknown = []) {
  const response = await api(host, method, body);
  if (!response.ok) throw Error(await response.text());
  return (await response.json()) as T;
}

test("a checkout is another workspace of the same host with its own files, Git state, provider cwd and threads", async () => {
  const { database, git, profile } = project;
  const start = () =>
    startHost({
      root,
      database,
      assets,
      run: async ({ cwd }, emit) => {
        emit({ type: "text", value: cwd });
      },
    });
  let host = start();
  try {
    await Bun.write(join(root, "README.md"), "root only");
    const catalog = await call<WorktreeCatalog>(host, "worktrees", [root]);
    expect(catalog.trees.map((item) => item.branch).sort()).toEqual([
      "feature/activity-feed",
      "fix/search-index",
      "main",
    ]);
    expect(catalog.trees.find((item) => item.locked)?.branch).toBe("fix/search-index");
    const request = {
      kind: "create",
      branch: "w/tags",
      ...catalog.bases.find((b) => b.ref === "release")!,
    };
    const opened = await call<{ root: string }>(host, "openWorktree", [root, request]);
    expect(opened).toEqual({ root: await realpath(opened.root) });
    expect(opened.root).not.toBe(root);
    const text = async (workspace: string) =>
      (await call<{ text: string }>(host, "read", [workspace, "README.md"])).text;
    expect(await text(opened.root)).toContain("# Orbit");
    expect(await text(root)).toBe("root only");
    expect(await call(host, "git", [opened.root])).toMatchObject({ branch: "w/tags" });
    expect(await call(host, "git", [root])).toMatchObject({ branch: "main" });
    expect(await call(host, "worktreeBranches", [root])).toMatchObject({
      [root]: "main",
      [opened.root]: "w/tags",
    });
    expect(git("rev-parse", "w/tags")).toBe(git("rev-parse", "release"));
    expect(git("rev-parse", "w/tags")).not.toBe(git("rev-parse", "main"));

    const info = await call<Info>(host, "init");
    const loaded = info.projects.map((item) => item.id);
    const thread: Thread = {
      ...info.state.threads[1],
      id: "in-checkout",
      worktree: opened.root,
      messages: [],
    };
    const recovery = {
      [root]: { "README.md": { text: "project draft", saved: "", version: "0" } },
      [opened.root]: { "README.md": { text: "checkout draft", saved: "", version: "0" } },
    };
    await call(host, "persist", [
      { ...info.state, threads: [thread, ...info.state.threads], recovery },
      loaded,
    ]);
    for (const [id, workspace] of [
      [thread.id, opened.root],
      ["in-project", root],
    ]) {
      const response = await api(host, "run", {
        workspace,
        provider: "codex",
        id,
        turnId: "cwd",
        prompt: "fixture",
        userText: "fixture",
        access: "read-only",
      });
      expect(await response.text()).toContain(JSON.stringify(workspace));
    }
    const turns = (workspace: string, id: string) => call<unknown[]>(host, "turns", [workspace, id]);
    expect(await turns(opened.root, thread.id)).toHaveLength(1);
    expect(await turns(root, thread.id)).toHaveLength(0);
    expect(await turns(opened.root, "in-project")).toHaveLength(0);

    expect(await call(host, "openWorktree", [opened.root, { kind: "open", path: root }])).toEqual({
      root,
    });
    expect(git("branch", "--show-current")).toBe("main");
    expect(await Bun.file(join(root, "README.md")).text()).toBe("root only");

    // A later session finds the checkout through the thread that names it.
    await host.close();
    host = start();
    expect(await call(host, "git", [opened.root])).toMatchObject({ branch: "w/tags" });
    const reopened = await call<Info>(host, "init");
    const saved = (id: string) => reopened.state.threads.find((item) => item.id === id)!;
    expect(reopened.state.recovery).toEqual(recovery);
    expect(saved(thread.id)).toMatchObject({
      project: thread.project,
      worktree: opened.root,
      messages: [{ role: "user", text: "fixture" }, { text: opened.root }],
    });
    expect(saved("in-project").worktree).toBeUndefined();
    expect(saved("in-project").messages[1].text).toBe(root);

    const elsewhere = join(profile, "elsewhere");
    await mkdir(elsewhere);
    git("-C", elsewhere, "init", "-b", "main");
    for (const workspace of [profile, elsewhere, join(root, "src"), opened.root + "-missing"]) {
      const refused = await api(host, "read", [workspace, "README.md"]);
      expect(refused.status).toBe(400);
      expect(await refused.text()).toBe("Unknown workspace");
    }
    expect(await call(host, "removeProject", [thread.project])).toBeTrue();
    for (const workspace of [opened.root, root])
      expect((await api(host, "read", [workspace, "README.md"])).status).toBe(400);
  } finally {
    await host.close();
  }
}, 30000);

test("reports per-checkout clean, modified, locked and missing states without dirtying the root", async () => {
  const { root, git, profile } = project;
  const path = join(profile, "Activity feed");
  const status = async () => (await worktrees(root)).trees.find((tree) => tree.path === path)!;
  expect((await status()).status).toBe("Clean");
  await Bun.write(join(root, ".git", "info", "exclude"), "ignored.log\n");
  await Bun.write(join(path, "ignored.log"), "ignored");
  expect((await status()).status).toBe("Clean");
  await Bun.write(join(path, "note.txt"), "untracked");
  expect((await status()).status).toBe("Modified");
  git("-C", path, "add", "note.txt");
  expect((await status()).status).toBe("Modified");
  git("-C", path, "commit", "-m", "note");
  expect((await status()).status).toBe("Clean");
  await Bun.write(join(path, "note.txt"), "unstaged");
  const { trees } = await worktrees(root);
  expect(trees.find((tree) => tree.path === path)?.status).toBe("Modified");
  expect(trees.find((tree) => tree.current)?.status).toBe("Clean");
  expect(trees.find((tree) => tree.locked)?.status).toBe("Locked");
  await rename(path, path + "-moved");
  expect(await status()).toMatchObject({ status: "Missing", unavailable: true });
}, 20000);

test("requires explicit reviewed context, links only its origin and never clones source state", async () => {
  const { database, git } = project;
  const host = startHost({ root, database, assets });
  try {
    const { state: source, projects } = await call<Info>(host, "init");
    const loaded = projects.map((item) => item.id);
    const thread = source.threads[0];
    thread.sessionId = "sensitiveSession";
    thread.access = "auto-accept-edits";
    thread.draft = "private draft";
    thread.messages.push({ role: "assistant", text: "private response" });
    source.recovery = { [root]: { "notes.md": { text: "sensitive changes", saved: "", version: "0" } } };
    await call(host, "persist", [source, loaded]);
    const read = (id = thread.id, workspace = root) =>
      call<WorktreeCatalog>(host, "worktrees", [workspace, id]);
    const { bases, context } = await read();
    expect(context).toEqual({ thread: thread.id, text: "What happens when the query is empty?" });
    const request = { kind: "create", branch: "w/context", ...bases[0] };
    for (const bad of [
      { ...context, text: "forged" },
      { ...context, thread: source.threads[1].id },
    ]) {
      expect((await api(host, "openWorktree", [root, { ...request, context: bad }])).status).toBe(400);
    }
    expect(git("branch", "--list", "w/context")).toBe("");
    const opened = await call<{ root: string; draft?: string }>(host, "openWorktree", [
      root,
      { ...request, context },
    ]);
    expect(opened).toEqual({ root: await realpath(opened.root), draft: context!.text });
    expect(await call(host, "git", [opened.root])).toMatchObject({ branch: "w/context" });
    expect((await read()).trees.find((item) => item.path === opened.root)?.link).toBe(
      "From this thread",
    );
    const other = await read(source.threads[1].id);
    expect(other.trees.find((item) => item.path === opened.root)?.link).toBeUndefined();
    const inside = await read(thread.id, opened.root);
    expect(inside.trees.find((item) => item.path === root)?.link).toBe("Source checkout");
    expect(inside.trees.find((item) => item.path === opened.root)?.current).toBeTrue();
    // The checkout starts without threads or unsaved text. Only the reviewed request went with it.
    const after = await call<Info>(host, "init");
    expect(after.state).toEqual(source);
    expect(after.activeTurns).toEqual([]);
    for (const text of [
      "my password is private",
      "sensitiveSession",
      "Bearer local",
      "https://example.invalid",
      "sk-fake-token",
      "user:pass",
      "session id is redacted",
    ]) {
      thread.messages.push({ role: "user", text });
      await call(host, "persist", [source, loaded]);
      expect((await read()).context).toBeUndefined();
    }
    expect(
      (await api(host, "openWorktree", [root, { ...request, branch: "w/stale", context }])).status,
    ).toBe(400);
    expect(git("branch", "--list", "w/stale")).toBe("");
  } finally {
    await host.close();
  }
}, 30000);

test("rejects foreign paths, subfolders, stale commits, invalid branches and linked destinations", async () => {
  const { root, profile, git } = project;
  const { bases, trees } = await worktrees(root);
  for (const path of [profile, join(root, "src"), join(root, ".git"), "../", root + "/../orbit"])
    await expect(resolveWorktree(root, { kind: "open", path })).rejects.toThrow();
  await expect(worktrees(join(root, "src"))).rejects.toThrow(/repository root/);
  const old = trees.find((item) => item.branch === "feature/activity-feed")!;
  await rename(old.path, old.path + "-moved");
  await mkdir(old.path);
  git("-C", old.path, "init", "-b", "other");
  expect((await worktrees(root)).trees.find((tree) => tree.path === old.path)).toMatchObject({
    status: "Unavailable",
    unavailable: true,
  });
  await expect(resolveWorktree(root, { kind: "open", path: old.path })).rejects.toThrow();
  const request = { kind: "create" as const, ...bases[0] };
  for (const branch of ["--force", "@{-1}", "../outside", "topic..test", "main", "topic:bad"])
    await expect(resolveWorktree(root, { ...request, branch })).rejects.toThrow();
  await expect(resolveWorktree(root, { ...request, branch: "w/test", commit: "HEAD" })).rejects.toThrow(
    /Base branch/,
  );
  await symlink(profile, root + ".wc-worktrees", process.platform === "win32" ? "junction" : "dir");
  await expect(resolveWorktree(root, { ...request, branch: "w/test" })).rejects.toThrow(/link/);
  expect(git("branch", "--list", "w/test")).toBe("");
}, 20000);

test("custom frontend cannot enumerate, open or work in worktrees", async () => {
  const custom = startHost({ ...project, assets, frontend: "custom" });
  try {
    expect((await call<Info>(custom, "init")).worktrees).toBeFalse();
    expect((await call<{ text: string }>(custom, "read", [root, "README.md"])).text).toContain(
      "# Orbit",
    );
    expect((await api(custom, "worktrees", [root])).status).toBe(400);
    expect((await api(custom, "openWorktree", [root, { kind: "open", path: root }])).status).toBe(400);
    const checkout = await realpath(join(project.profile, "Activity feed"));
    const refused = await api(custom, "read", [checkout, "README.md"]);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toBe("Unknown workspace");
  } finally {
    await custom.close();
  }
});

test("rebuild reload follows index replacements but ignores missing builds, unrelated writes and close", async () => {
  const dir = join(project.profile, "build");
  await mkdir(dir);
  await Bun.write(join(dir, "index.html"), "first");
  let count = 0;
  const stop = watchFrontend(dir, () => {
    count++;
  });
  try {
    await Bun.write(join(dir, "other.js"), "ignore");
    await Bun.sleep(700);
    expect(count).toBe(0);
    await rename(dir, dir + "-old");
    await Bun.sleep(400);
    expect(count).toBe(0);
    await mkdir(dir);
    await Bun.write(join(dir, "index.html"), "replaced");
    await Bun.sleep(850);
    expect(count).toBe(1);
  } finally {
    stop();
  }
  await Bun.write(join(dir, "index.html"), "later");
  await Bun.sleep(700);
  expect(count).toBe(1);
}, 10000);

const options = { worktreeFolder: "", worktreeFromRemote: false, worktreeSubmodules: "none" } as const;
async function request(branch: string, ref = "main") {
  const base = (await worktrees(project.root)).bases.find((b) => b.ref === ref)!;
  return { kind: "create", branch, ...base } as const;
}
test("a new thread starts from the default branch, and nowhere without commits", async () => {
  const { git, profile } = project;
  const start = await worktreeStart(root);
  expect(start?.base).toBe("main");
  expect(start?.bases).toContainEqual({ ref: "release", commit: git("rev-parse", "release") });
  expect(start?.trees.map(({ branch }) => branch)).toContain("feature/activity-feed");
  const feed = await realpath(join(profile, "Activity feed"));
  expect((await worktreeStart(feed))?.base).toBe("main");
  git("checkout", "--quiet", "--detach");
  expect((await worktreeStart(root))?.base).toBe("main");
  git("branch", "--move", "main", "trunk");
  expect((await worktreeStart(feed))?.base).toBe("feature/activity-feed");
  const empty = join(profile, "empty");
  await mkdir(empty);
  expect(await worktreeStart(await realpath(empty))).toBeNull();
  git("init", "--quiet", empty);
  expect(await worktreeStart(await realpath(empty))).toBeNull();
});
test("creates worktrees in the chosen folder and refuses a relative one", async () => {
  const worktreeFolder = join(project.profile, "Elsewhere");
  const path = await resolveWorktree(project.root, await request("w/there"), {
    ...options,
    worktreeFolder,
  });
  expect(path.startsWith(join(await realpath(worktreeFolder), "orbit"))).toBeTrue();
  const relative = resolveWorktree(project.root, await request("w/relative"), {
    ...options,
    worktreeFolder: "trees",
  });
  await expect(relative).rejects.toThrow("full path");
  expect(project.git("branch", "--list", "w/relative")).toBe("");
});
test("starts from the remote branch when asked, and locally when the remote has none", async () => {
  const { root, git, profile } = project;
  const local = git("rev-parse", "main");
  git("clone", "--bare", "--quiet", root, join(profile, "origin.git"));
  git("remote", "add", "origin", join(profile, "origin.git"));
  git("checkout", "--quiet", "-b", "ahead");
  git("commit", "--allow-empty", "-m", "Only on the remote");
  git("push", "--quiet", "origin", "ahead:main");
  git("checkout", "--quiet", "main");
  const remote = { ...options, worktreeFromRemote: true };
  await resolveWorktree(root, await request("w/local"), options);
  await resolveWorktree(root, await request("w/remote"), remote);
  expect(git("rev-parse", "w/local")).toBe(local);
  expect(git("rev-parse", "w/remote")).toBe(git("rev-parse", "ahead"));
  expect(git("rev-parse", "main")).toBe(local);
  git("branch", "unpublished", "release");
  await resolveWorktree(root, await request("w/unpublished", "unpublished"), remote);
  expect(git("rev-parse", "w/unpublished")).toBe(git("rev-parse", "release"));
  git("remote", "set-url", "origin", join(profile, "gone.git"));
  const offline = resolveWorktree(root, await request("w/offline"), remote);
  await expect(offline).rejects.toThrow("Could not fetch main from origin");
  expect(git("branch", "--list", "w/offline")).toBe("");
});
test("starts from a remote branch as last fetched, or as the remote has it now", async () => {
  const { root, git, profile } = project;
  const origin = join(profile, "origin.git");
  git("clone", "--bare", "--quiet", root, origin);
  git("remote", "add", "origin", origin);
  git("push", "--quiet", "origin", "release:team/search");
  git("fetch", "--quiet", "origin");
  const known = git("rev-parse", "release");
  const base = (await worktreeStart(root))?.remotes?.find(({ ref }) => ref === "origin/team/search");
  expect(base).toEqual({ ref: "origin/team/search", commit: known });
  git("--git-dir", origin, "update-ref", "refs/heads/team/search", git("rev-parse", "main"));
  const wanted = (branch: string) => ({ kind: "create", branch, ...base! }) as const;
  await resolveWorktree(root, wanted("w/known"), options);
  await resolveWorktree(root, wanted("w/fetched"), { ...options, worktreeFromRemote: true });
  expect(git("rev-parse", "w/known")).toBe(known);
  expect(git("rev-parse", "w/fetched")).toBe(git("rev-parse", "main"));
});
test("fills submodules only when asked", async () => {
  const { root, git, profile } = project;
  const library = join(profile, "library.git");
  git("clone", "--bare", "--quiet", root, library);
  git("-C", library, "update-server-info");
  using server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const file = Bun.file(join(profile, new URL(request.url).pathname));
      return (await file.exists()) ? new Response(file) : new Response(null, { status: 404 });
    },
  });
  await Bun.write(
    join(root, ".gitmodules"),
    `[submodule "library"]\n\tpath = library\n\turl = ${server.url}library.git\n`,
  );
  git("add", ".gitmodules");
  git("update-index", "--add", "--cacheinfo", "160000," + git("rev-parse", "main") + ",library");
  git("commit", "-m", "Library");
  const empty = await resolveWorktree(root, await request("w/empty"), options);
  expect(await Bun.file(join(empty, "library/README.md")).exists()).toBeFalse();
  const filled = await resolveWorktree(root, await request("w/filled"), {
    ...options,
    worktreeSubmodules: "top-level",
  });
  expect(await Bun.file(join(filled, "library/README.md")).text()).toContain("# Orbit");
});

test("a project is not removed while its thread runs in a checkout that is a project of its own", async () => {
  const checkout = await realpath(join(project.profile, "Activity feed"));
  const host = startHost({
    root,
    database: project.database,
    assets,
    run(input, emit) {
      emit({ type: "text", value: "started" });
      return new Promise((done) => input.signal.addEventListener("abort", () => done(), { once: true }));
    },
  });
  try {
    const info = await call<Info>(host, "init");
    const [orbit] = info.projects;
    const { project: feed } = await call<{ project: { id: string } }>(host, "addProject", [checkout]);
    await call(host, "openWorktree", [root, { kind: "open", path: checkout }]);
    const thread: Thread = { ...info.state.threads[0], id: "in-checkout", worktree: checkout };
    await call(host, "persist", [
      { ...info.state, threads: [thread, ...info.state.threads] },
      [orbit.id, feed.id],
    ]);
    const turn = await api(host, "run", {
      workspace: checkout,
      provider: "codex",
      id: thread.id,
      turnId: "busy",
      prompt: "wait",
      userText: "wait",
      access: "read-only",
    });
    const reader = turn.body!.getReader();
    await reader.read();
    for (const id of [orbit.id, feed.id]) {
      const refused = await api(host, "removeProject", [id]);
      expect(refused.status).toBe(400);
      expect(await refused.text()).toMatch(/^Stop the running threads in /);
    }
    expect(await call(host, "cancel", [thread.id])).toBeTrue();
    while (!(await reader.read()).done);
    // The checkout stays the workspace of the thread that still names it.
    expect(await call(host, "removeProject", [feed.id])).toBeTrue();
    expect(await call(host, "git", [checkout])).toMatchObject({ branch: "feature/activity-feed" });
    expect(await call(host, "removeProject", [orbit.id])).toBeTrue();
    expect((await api(host, "git", [checkout])).status).toBe(400);
  } finally {
    await host.close();
  }
}, 30000);

test("a thread is deleted with its turns when its checkout or its project folder is gone", async () => {
  const { database, git } = project;
  const checkout = await realpath(join(project.profile, "Activity feed"));
  const run: NonNullable<Parameters<typeof startHost>[0]["run"]> = async (input, emit) => {
    emit({ type: "text", value: "started" });
    if (input.prompt === "wait")
      await new Promise<void>((done) =>
        input.signal.addEventListener("abort", () => done(), { once: true }),
      );
  };
  const job = (workspace: string, id: string, prompt: string) => ({
    workspace,
    provider: "codex",
    id,
    turnId: id + "-turn",
    prompt,
    userText: prompt,
    access: "read-only",
  });
  const turns = () => {
    using db = new Database(database, { readonly: true });
    return db.query("SELECT thread FROM turns ORDER BY thread").values().flat();
  };
  let host = startHost({ root, database, assets, run });
  try {
    const info = await call<Info>(host, "init");
    await call(host, "openWorktree", [root, { kind: "open", path: checkout }]);
    const saved = info.state.threads[0];
    const threads: Thread[] = [
      { ...saved, id: "in-checkout", worktree: checkout },
      { ...saved, id: "in-project" },
    ];
    await call(host, "persist", [{ ...info.state, threads }, [info.projects[0].id]]);
    for (const thread of threads)
      expect(await (await api(host, "run", job(rootOf(thread), thread.id, "go"))).text()).toContain(
        '"end"',
      );
    const busy = await api(host, "run", job(root, "busy", "wait"));
    const reader = busy.body!.getReader();
    await reader.read();
    const refused = await api(host, "forgetThread", [root, "busy"]);
    expect([refused.status, await refused.text()]).toEqual([
      400,
      "Stop this thread before deleting it.",
    ]);
    expect(await call(host, "cancel", ["busy"])).toBeTrue();
    while (!(await reader.read()).done);
    expect(await call(host, "forgetThread", [root, "busy"])).toBeTrue();
    expect(turns()).toEqual(["in-checkout", "in-project"]);
    await host.close();

    git("worktree", "remove", "--force", checkout);
    await rename(root, root + "-moved");
    host = startHost({ database, assets });
    const reopened = await call<Info>(host, "init");
    expect(reopened.state.threads.map((thread) => thread.id)).toEqual(["in-checkout", "in-project"]);
    for (const thread of reopened.state.threads)
      expect(await call(host, "forgetThread", [rootOf(thread), thread.id])).toBeTrue();
    expect(turns()).toEqual([]);
  } finally {
    await host.close();
  }
  function rootOf(thread: Thread) {
    return thread.worktree ?? root;
  }
}, 30000);

test("a new worktree holds only what the project's sparse checkout patterns name", async () => {
  const { git } = project;
  const share = (path: string) =>
    Bun.write(join(root, "w.json"), JSON.stringify({ worktreeSparsePatternsPath: path }));
  await Bun.write(join(root, "assets/video.txt"), "large");
  git("add", ".");
  git("commit", "-m", "Assets");
  await Bun.write(join(root, ".sparse"), "/*\n!/assets/\n");
  await Bun.write(join(project.profile, "outside"), "/*\n");
  const host = startHost({ root, database: project.database, assets });
  try {
    const { bases } = await call<WorktreeCatalog>(host, "worktrees", [root]);
    const create = (branch: string) =>
      call<{ root: string }>(host, "openWorktree", [
        root,
        { kind: "create", branch, ...bases.find((base) => base.ref === "main")! },
      ]);
    await share(".sparse");
    const opened = (await create("w/sparse")).root;
    expect(existsSync(join(opened, "README.md"))).toBe(true);
    expect(existsSync(join(opened, "assets"))).toBe(false);
    // What is left out is neither a change here nor missing from the project's own folder.
    expect(await call(host, "git", [opened])).toMatchObject({ branch: "w/sparse", changes: [] });
    expect(existsSync(join(root, "assets/video.txt"))).toBe(true);
    for (const path of ["missing", "../outside"]) {
      await share(path);
      await expect(create("w/none")).rejects.toThrow("which is not a file in the project.");
    }
    expect(git("branch", "--list", "w/none")).toBe("");
  } finally {
    await host.close();
  }
});
