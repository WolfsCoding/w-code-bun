import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Project, Repo, Repository } from "@w-code/contracts";
import type { ProjectFolders } from "@w-code/contracts/project";
import { startHost } from "..";

let folder: string, root: string;
let host: ReturnType<typeof startHost>;
let begun = () => {};
let end = () => {};
function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const config = ["user.name=Test", "user.email=test@example.invalid", "commit.gpgSign=false"];
  const p = Bun.spawnSync(["git", ...config.flatMap((item) => ["-c", item]), ...args], { cwd, env });
  if (p.exitCode) throw Error(p.stderr.toString());
}
async function repository(path: string) {
  await mkdir(path, { recursive: true });
  git(path, "init", "-b", "main");
  await Bun.write(join(path, "a.txt"), "one\n");
  git(path, "add", ".");
  git(path, "commit", "-m", "One");
  return path;
}
const post = (method: string, body: unknown) =>
  fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(body),
  });
async function call<T>(method: string, ...args: unknown[]) {
  const response = await post(method, args);
  if (!response.ok) throw Error(await response.text());
  return (await response.json()) as T;
}
beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), "wcb-host-repositories-")));
  root = join(folder, "shop");
  await repository(join(root, "api"));
  await repository(join(root, "packages/core"));
  host = startHost({
    root,
    database: join(folder, "state.sqlite"),
    assets: resolve(import.meta.dir, "../../../../examples/frontend"),
    run: () =>
      new Promise<void>((done) => {
        end = done;
        begun();
      }),
  });
});
afterEach(async () => {
  await host.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 3 });
});

test("the repositories of a project answer for themselves", async () => {
  await Bun.write(join(root, "api/a.txt"), "two\n");
  const found = await call<Repository[]>("repositories", root);
  expect(found.map(({ path, changes }) => [path, changes])).toEqual([
    ["api", 1],
    ["packages/core", 0],
  ]);
  const before = await call<Repo>("git", found[0].root);
  await call("gitAction", found[0].root, {
    kind: "stage",
    paths: ["a.txt"],
    revision: before.checkout!.revision,
  });
  const after = await call<Repo>("git", found[0].root);
  expect(after.checkout!.staged.map((file) => file.path)).toEqual(["a.txt"]);
});

test("only found repositories are opened, never a link, a plain folder, a broken or an ignored one", async () => {
  const outside = await repository(join(folder, "private"));
  await symlink(outside, join(root, "linked"), "junction");
  await Bun.write(join(root, "w.json"), JSON.stringify({ ignoreRepositories: ["packages/core"] }));
  await Bun.write(join(root, "broken/.git/HEAD"), "ref: refs/heads/main\n");
  for (const path of ["linked", "packages", "packages/core", "broken", "api/.git", "../private"])
    await expect(call("git", join(root, path))).rejects.toThrow();
  expect((await call<Repo>("git", join(root, "api"))).branch).toBe("main");
});

test("a folder outside the project belongs to it once it is added", async () => {
  const outside = await repository(join(folder, "library"));
  const [{ id }] = await call<Project[]>("projects");
  const paths = async () => (await call<Repository[]>("repositories", root)).map(({ path }) => path);
  await expect(call("git", outside)).rejects.toThrow();
  await expect(call("updateProject", id, { track: root })).rejects.toThrow("own folder");
  await expect(call("updateProject", id, { track: join(folder, "none") })).rejects.toThrow();

  expect((await call<Project>("updateProject", id, { track: outside })).tracked).toEqual([outside]);
  expect(await paths()).toEqual(["api", "packages/core", outside]);
  expect((await call<Repo>("git", outside)).branch).toBe("main");
  const { folders } = await call<ProjectFolders>("projectFolders", id);
  expect(folders.at(-1)).toEqual({ path: outside, name: "library", state: "git" });

  await call("updateProject", id, { untrack: outside });
  expect(await paths()).toEqual(["api", "packages/core"]);
  await expect(call("git", outside)).rejects.toThrow();
});

test("branches of a repository stay while an agent works in the project", async () => {
  const api = join(root, "api");
  await call("git", api);
  const working = new Promise<void>((done) => (begun = done));
  const job = { id: "job", provider: "codex", prompt: "go", access: "read-only", workspace: root };
  const turn = post("run", { ...job, turnId: crypto.randomUUID(), userText: "go" });
  await working;
  await expect(call("branchAction", api, { kind: "create", name: "other" })).rejects.toThrow(
    "An agent is working in this folder.",
  );
  end();
  await (await turn).text();
  expect((await call<Repo>("git", api)).branch).toBe("main");
});

test("branches stay while an agent works in a project that is a folder of the repository", async () => {
  const api = join(root, "api");
  const web = join(api, "web");
  await mkdir(web);
  const vendor = await repository(join(api, "vendor"));
  for (const path of [api, web, vendor]) await call("addProject", path);
  const during = async (workspace: string, name: string) => {
    const working = new Promise<void>((done) => (begun = done));
    const job = { id: name, provider: "codex", prompt: "go", access: "read-only", workspace };
    const turn = post("run", { ...job, turnId: crypto.randomUUID(), userText: "go" });
    await working;
    const switched = await call("branchAction", api, { kind: "create", name }).then(() => true, String);
    end();
    await (await turn).text();
    return switched;
  };
  expect(await during(web, "in-folder")).toContain("An agent is working in this folder.");
  expect(await during(vendor, "in-other-repository")).toBe(true);
});
