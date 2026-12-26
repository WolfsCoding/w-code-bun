import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project } from "@w-code/contracts";
import type { ProjectAction } from "@w-code/contracts/project";
import { git, resolveWorktree } from "@w-code/workspace/worktrees";
import { runPlace, taskBranch } from "./runPlace";

let folder: string;
let project: Project;
beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), "wcb-place-")));
  const root = join(folder, "orbit");
  await Bun.write(join(root, "README.md"), "# Orbit\n");
  project = { id: root, root, name: "orbit" };
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["config", "user.name", "Test"],
    ["config", "user.email", "test@example.invalid"],
    ["add", "."],
    ["commit", "-qm", "First"],
    ["branch", "steady"],
    ["checkout", "-qb", "next"],
  ])
    await git(root, ...args);
  await Bun.write(join(root, "next.md"), "Next\n");
  await git(root, "add", ".");
  await git(root, "commit", "-qm", "Second");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const place = (actions: Partial<ProjectAction>[] = [], base?: string, stop = new AbortController()) =>
  runPlace(project, { base, task: "Müll & Mehr", day: "2026-07-01" }, stop.signal, {
    open: ({ root }, request) => resolveWorktree(root, request),
    prefix: () => "wc/",
    actions: () =>
      actions.map((action, i) => ({
        ...{ id: "a" + i, name: "Install", command: "", icon: "play" },
        ...action,
      })) as ProjectAction[],
  });
const branches = async () =>
  (await git(project.root, "for-each-ref", "--format=%(refname:short)", "refs/heads/"))
    .trim()
    .split(/\s+/);

test("a worktree starts from the open branch or the chosen one, each on a new branch", async () => {
  const first = await place();
  expect(existsSync(join(first.root, "next.md"))).toBeTrue();
  const second = await place([], "steady");
  expect(existsSync(join(second.root, "next.md"))).toBeFalse();
  expect(await branches()).toEqual([
    "main",
    "next",
    "steady",
    "wc/mull-mehr-2026-07-01",
    "wc/mull-mehr-2026-07-01-2",
  ]);
  await expect(place([], "gone")).rejects.toThrow("There is no branch gone anymore.");
  await second.discard();
  expect(existsSync(second.root)).toBeFalse();
  expect(await branches()).not.toContain("wc/mull-mehr-2026-07-01-2");
});

test("setup runs in the worktree, and a failed one takes the worktree back", async () => {
  const echo =
    process.platform === "win32"
      ? 'echo "%WCODE_PROJECT_ROOT%"> ready.txt'
      : 'echo "\\"$WCODE_PROJECT_ROOT\\"" > ready.txt';
  const install = { runOnWorktreeCreate: true, async: false } as const;
  const made = await place([{ command: "exit 3" }, { command: echo, ...install }]);
  expect((await Bun.file(join(made.root, "ready.txt")).text()).trim()).toBe(`"${project.root}"`);
  await expect(place([{ command: "exit 3", ...install }])).rejects.toThrow(
    "Install did not finish in the new worktree.",
  );
  expect((await branches()).length).toBe(4);
  expect((await readdir(join(folder, "orbit.wc-worktrees"))).length).toBe(1);
});

test("a branch never gets a name Git has to refuse", () => {
  expect(taskBranch("wc", "Nightly", "2026-07-01", ["WC"])).toBe("wc-nightly-2026-07-01");
  expect(taskBranch("", "夜", "2026-07-01", ["task-2026-07-01"])).toBe("task-2026-07-01-2");
});
