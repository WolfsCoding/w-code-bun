import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, realpath, rename, rm, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { worktreeFixture } from "../../scripts/worktreeFixture";
import { watchFrontend } from "../../apps/desktop/frontendReload";
import { startHost } from "./index";
import { startWebWorkbench } from "./webWorkbench";
import { resolveWorktree, worktrees } from "../workspace/worktrees";
import type { Info, WorktreeCatalog } from "../protocol";

const assets = resolve(import.meta.dir, "../../examples/frontend");
let project: Awaited<ReturnType<typeof worktreeFixture>>;
beforeEach(async () => {
  project = await worktreeFixture();
});
afterEach(async () => {
  await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
});

function api(url: string, method: string, body: unknown = [], token = new URL(url).hash.slice(1)) {
  const { origin } = new URL(url);
  return fetch(origin + "/api/" + method, {
    method: "POST",
    headers: { origin, authorization: "Bearer " + token },
    body: JSON.stringify(body),
  });
}

test("isolates web checkout capabilities, saved state, file contents and provider cwd", async () => {
  const { root, database } = project;
  const web = startWebWorkbench({
    root,
    database,
    assets,
    run: async ({ cwd }, emit) => {
      emit({ type: "text", value: cwd });
    },
  });
  try {
    await Bun.write(join(root, "README.md"), "root only");
    const catalog = (await (await api(web.url, "worktrees")).json()) as WorktreeCatalog;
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
    const created = await api(web.url, "openWorktree", [request]);
    if (!created.ok) throw Error(await created.text());
    const { url } = (await created.json()) as { url: string };
    expect(new URL(url).origin).not.toBe(new URL(web.url).origin);
    expect((await api(url, "init", [], new URL(web.url).hash.slice(1))).status).toBe(403);
    const child = (await (await api(url, "init")).json()) as Info;
    expect(child.root).toBe(await realpath(child.root));
    expect(child.state).toBeNull();
    expect(await (await api(url, "read", ["README.md"])).text()).toContain("# Orbit");
    expect(await (await api(url, "git")).json()).toMatchObject({ branch: "w/tags" });
    expect(project.git("rev-parse", "w/tags")).toBe(project.git("rev-parse", "release"));
    expect(project.git("rev-parse", "w/tags")).not.toBe(project.git("rev-parse", "main"));
    const original = (await (await api(web.url, "init")).json()) as Info;
    await api(url, "persist", [{ ...original.state, theme: "light" }]);
    expect(await (await api(web.url, "init")).json()).toMatchObject({ state: { theme: "midnight" } });
    expect(await (await api(url, "init")).json()).toMatchObject({ state: { theme: "light" } });
    for (const [target, cwd] of [
      [url, child.root],
      [web.url, original.root],
    ]) {
      const response = await api(target, "run", {
        provider: "codex",
        id: "a",
        prompt: "fixture",
        access: "read-only",
      });
      expect(await response.text()).toContain(JSON.stringify(cwd));
    }
    const reopen = await api(url, "openWorktree", [{ kind: "open", path: original.root }]);
    expect(await reopen.json()).toEqual({ url: web.url });
    expect(project.git("branch", "--show-current")).toBe("main");
    expect(await Bun.file(join(root, "README.md")).text()).toBe("root only");
  } finally {
    web.close();
  }
}, 20000);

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
  const { root, database, git } = project;
  const web = startWebWorkbench({ root, database, assets });
  try {
    const source = ((await (await api(web.url, "init")).json()) as Info).state!;
    const thread = source.threads[0];
    thread.sessionId = "sensitiveSession";
    thread.access = "auto-accept-edits";
    thread.draft = "private draft";
    thread.messages.push({ role: "assistant", text: "private response" });
    source.recovery = { "notes.md": { text: "sensitive changes", saved: "", version: "0" } };
    await api(web.url, "persist", [source]);
    const read = async () =>
      (await (await api(web.url, "worktrees", [thread.id])).json()) as WorktreeCatalog;
    const { bases, context } = await read();
    expect(context).toEqual({ thread: thread.id, text: "What happens when the query is empty?" });
    const request = { kind: "create", branch: "w/context", ...bases[0] };
    for (const bad of [
      { ...context, text: "forged" },
      { ...context, thread: source.threads[1].id },
    ]) {
      expect((await api(web.url, "openWorktree", [{ ...request, context: bad }])).status).toBe(400);
    }
    expect(git("branch", "--list", "w/context")).toBe("");
    const created = await api(web.url, "openWorktree", [{ ...request, context }]);
    const { url } = (await created.json()) as { url: string };
    const child = (await (await api(url, "init")).json()) as Info;
    expect(child.state).toBeNull();
    expect(child.worktreeDraft).toBe(context!.text);
    expect(JSON.stringify(child)).not.toMatch(
      /sensitiveSession|auto-accept-edits|sensitive changes|private response|private draft/,
    );
    expect((await read()).trees.find((item) => item.path === child.root)?.link).toBe("From this thread");
    const other = (await (
      await api(web.url, "worktrees", [source.threads[1].id])
    ).json()) as WorktreeCatalog;
    expect(other.trees.find((item) => item.path === child.root)?.link).toBeUndefined();
    expect(((await (await api(web.url, "init")).json()) as Info).state).toEqual(source);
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
      await api(web.url, "persist", [source]);
      expect((await read()).context).toBeUndefined();
    }
    expect(
      (await api(web.url, "openWorktree", [{ ...request, branch: "w/stale", context }])).status,
    ).toBe(400);
    expect(git("branch", "--list", "w/stale")).toBe("");
  } finally {
    web.close();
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

test("custom frontend cannot enumerate or open worktrees", async () => {
  const custom = startHost({ ...project, assets, stateKey: "custom", openWorktree: () => ({}) });
  try {
    expect((await api(custom.url, "worktrees")).status).toBe(400);
    expect((await api(custom.url, "openWorktree", [{ kind: "open", path: project.root }])).status).toBe(
      400,
    );
  } finally {
    custom.close();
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
