import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { realpath, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fixture } from "@w-code/testing/fixture";
import { generateTextWith, type TextRequest } from "@w-code/agents/textGeneration";
import { startHost } from "..";

const assets = resolve(import.meta.dir, "../../../../examples/frontend");
const fake = resolve(import.meta.dir, "../../../../packages/agents/src/fixtures/fake-cli.ts");
let project: Awaited<ReturnType<typeof fixture>>;
let root: string;
let host: ReturnType<typeof startHost>;
let calls: TextRequest[];
let asked: PromiseWithResolvers<void>;
let mode: string;

beforeEach(async () => {
  project = await fixture();
  root = await realpath(project.root);
  calls = [];
  asked = Promise.withResolvers();
  mode = "text";
  host = startHost({
    ...project,
    assets,
    run: async () => {},
    generate(request) {
      calls.push(request);
      const answer = generateTextWith(request, [process.execPath, fake, request.provider, mode]);
      asked.resolve();
      return answer;
    },
  });
});
afterEach(async () => {
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
});
async function api(name: string, ...args: unknown[]) {
  const response = await fetch(host.origin + "/api/" + name, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  return response.ok ? response.json() : "Error: " + (await response.text());
}
const title = (patch = {}) =>
  api("generateTitle", root, {
    thread: "a",
    provider: "codex",
    message: "make search ignore case",
    ...patch,
  });

test("a title comes back clean from the provider the thread uses, with its small model", async () => {
  await api("preferences", "device", { textProvider: "thread" });
  expect(await title()).toBe("Case-insensitive search");
  expect(await title({ provider: "claude", previous: "Search" })).toBe("Search casing");
  expect(calls.map(({ provider, model }) => [provider, model])).toEqual([
    ["codex", "gpt-6-luna"],
    ["claude", "claude-haiku-5-5"],
  ]);
  expect(calls[0].prompt).toContain("make search ignore case");
  const spent = await api("usage");
  expect(spent).toMatchObject([
    { kind: "title", thread: "a", provider: "codex", model: "gpt-6-luna", input: 700, output: 20 },
    { kind: "title", provider: "claude", model: "claude-test-small", input: 600, output: 30 },
  ]);
  // No turn, session or message is recorded for the thread.
  expect(await api("turns", root, "a")).toEqual([]);
  const db = new Database(project.database);
  for (const table of ["turnEvents", "turnUsage", "codexSessions"])
    expect(db.query("SELECT * FROM " + table).all()).toEqual([]);
  db.close();
});

test("settings pick the provider, the model and the instructions, and a project can override them", async () => {
  await api("preferences", "device", { textProvider: "claude", titleInstructions: "Use\nGerman." });
  await title();
  await api("preferences", "project", { textProvider: "codex", codexTextModel: "gpt-test" }, root);
  await title();
  expect(calls.map(({ provider, model }) => [provider, model])).toEqual([
    ["claude", "claude-haiku-5-5"],
    ["codex", "gpt-test"],
  ]);
  expect(calls[1].prompt).toEndWith("Title instructions from the user:\nUse\nGerman.");
  expect(await api("preferences", "device", { titleInstructions: "a\0b" })).toStartWith("Error:");
});

test("a branch name follows the project's naming, and an unusable one is an error", async () => {
  const branch = (message = "make search ignore case") =>
    api("generateBranchName", root, { thread: "a", provider: "codex", message });
  await api("preferences", "device", { branchPrefix: "w/" });
  expect(await branch()).toBe("w/feat/ignore-case");
  await api("preferences", "project", { branchNaming: "semantic" }, root);
  expect(await branch()).toBe("feat/ignore-case");
  const custom = { branchNaming: "custom", branchInstructions: "Use the issue ID." };
  await api("preferences", "project", custom, root);
  // The complete name has to come from the model, and Git takes no spaces.
  expect(await branch()).toBe("Error: The model gave no usable name.");
  expect(calls.at(-1)!.prompt).toEndWith("Use the issue ID.");
  expect(await branch(" ")).toStartWith("Error:");
  expect(await api("usage")).toMatchObject([{ kind: "branch" }, { kind: "branch" }, { kind: "branch" }]);
});

test("a commit message describes the change and commits nothing", async () => {
  const commit = () => api("generateCommitMessage", root, "a", "codex");
  expect(await commit()).toBe("Error: This folder is not a Git repository.");
  const git = (...args: string[]) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/.test(key)));
    expect(Bun.spawnSync(["git", ...args], { cwd: root, env }).exitCode).toBe(0);
  };
  git("init", "-b", "main");
  await Bun.write(root + "/.env", "TOKEN=hunter2\n");
  expect(await commit()).toEqual({
    message: "Ignore case in project search\n\n- Trim the query first",
    skipped: [".env"],
  });
  expect(calls[0].prompt).toContain("export function searchProjects");
  expect(calls[0].prompt).not.toContain("hunter2");
  git("add", ".env");
  expect(await commit()).toContain("may hold secrets");
  expect(calls).toHaveLength(1);
  const { checkout } = await api("git", root);
  expect(checkout.head).toBe("");
  git("reset", "-q");

  mode = "hang";
  asked = Promise.withResolvers();
  const stopped = commit();
  await asked.promise;
  expect(await api("cancelCommitMessage", root, "a")).toBeTrue();
  expect(await stopped).toStartWith("Error:");
  expect(calls.at(-1)!.signal.aborted).toBeTrue();
});

test("a pull request text describes the commits a base lacks and creates nothing", async () => {
  const git = (...args: string[]) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/.test(key)));
    const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
    expect(Bun.spawnSync(["git", ...identity, ...args], { cwd: root, env }).exitCode).toBe(0);
  };
  git("init", "-b", "main");
  await Bun.write(root + "/.github/pull_request_template.md", "## Expected impact");
  git("add", ".");
  git("commit", "-m", "Start", "--no-gpg-sign");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const write = () => api("generatePullText", root, "a", "codex", "main");
  expect(await write()).toBe("Error: There are no commits to describe.");
  expect(await api("generatePullText", root, "a", "codex", "gone")).toContain("Choose a branch");
  await Bun.write(root + "/.env", "TOKEN=hunter2\n");
  await Bun.write(root + "/tags.ts", "export type Tag = string;\n");
  git("add", ".");
  git("commit", "-m", "Give every project tags", "--no-gpg-sign");
  await api("preferences", "device", { pullInstructions: "Rhyme." });
  expect(await write()).toEqual({
    title: "Case-insensitive search",
    body: "- Trim the query first",
    skipped: [".env"],
  });
  expect(calls).toHaveLength(1);
  expect(calls[0].prompt).toContain("+export type Tag = string;");
  expect(calls[0].prompt).toContain("Rhyme.");
  expect(calls[0].prompt).toContain("## Expected impact");
  expect(calls[0].prompt).not.toContain("hunter2");
  expect(await api("usage")).toMatchObject([{ kind: "pull", thread: "a" }]);
  await api(
    "preferences",
    "project",
    {
      commitStyle: "custom",
      commitInstructions: "Use German.",
      followChangeRequestTemplates: false,
      sourceControlModel: { provider: "claude", model: "claude-test", effort: "" },
    },
    root,
  );
  await write();
  expect(calls[1]).toMatchObject({ provider: "claude", model: "claude-test" });
  expect(calls[1].prompt).not.toContain("## Expected impact");
  expect(calls[1].prompt).toContain("Use German.");
});

test("a failing CLI, a second request, a deleted thread and a closing app all end the call", async () => {
  mode = "crash";
  expect(await title()).toBe("Error: Codex: boom");
  expect(await title({ message: " " })).toStartWith("Error:");
  expect(calls).toHaveLength(1);

  mode = "hang";
  asked = Promise.withResolvers();
  const first = title();
  await asked.promise;
  mode = "text";
  expect(await title()).toBe("Case-insensitive search");
  expect(await first).toStartWith("Error:");

  mode = "hang";
  asked = Promise.withResolvers();
  const deleted = title();
  await asked.promise;
  await api("forgetThread", root, "a");
  expect(await deleted).toStartWith("Error:");

  asked = Promise.withResolvers();
  const open = title().catch(() => "closed");
  await asked.promise;
  await host.close();
  await open;
  expect(calls.at(-1)!.signal.aborted).toBeTrue();
});
