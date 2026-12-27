import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, realpath, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { fixture } from "@w-code/testing/fixture";
import { resolvePreferences } from "@w-code/preferences";
import type { PreferenceSnapshot, ProjectAction } from "@w-code/contracts";
import type { ProjectConfig } from "@w-code/contracts/project";
import { startHost } from "..";

let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
let root: string;
const assets = join(import.meta.dir, "../../../../examples/frontend");
const start = () => startHost({ ...project, assets });
async function call<T>(method: string, ...args: unknown[]): Promise<T> {
  const response = await fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw Error(await response.text());
  return response.json();
}
const share = (config: unknown) =>
  Bun.write(join(root, "w.json"), typeof config === "string" ? config : JSON.stringify(config));
const read = () => call<ProjectConfig>("projectConfig", root);
const states = async () => (await read()).actions.map(({ name, allowed }) => [name, allowed]);
const allow = (actions: ProjectAction[]) => call("allowActions", root, actions);
const setup = { name: "Setup", command: "bun install", runOnWorktreeCreate: true, async: false };
const dev = { name: "Dev", command: "bun dev", icon: "build", previewUrl: "http://localhost:3000" };

beforeEach(async () => {
  project = await fixture();
  root = await realpath(project.root);
  host = start();
  await call("init");
});
afterEach(async () => {
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
});

test("a shared action is allowed once, exactly as it is, and again after any change", async () => {
  expect(await read()).toEqual({ actions: [], ignored: [] });
  await share({ scripts: [setup, dev], ignoreRepositories: ["./vendor/big/"] });
  const { actions, ignored } = await read();
  expect(ignored).toEqual(["vendor/big"]);
  expect(actions).toEqual([
    { ...setup, id: "w.json/Setup", icon: "play", allowed: false } as ProjectAction,
    { ...dev, id: "w.json/Dev", allowed: false } as ProjectAction,
  ]);
  await allow([actions[0]]);
  expect(await states()).toEqual([
    ["Setup", true],
    ["Dev", false],
  ]);
  // The answer is kept over a restart, and another icon runs nothing else.
  await host.close();
  host = start();
  await call("init");
  await share({ scripts: [{ ...setup, icon: "configure" }, dev] });
  expect((await states())[0]).toEqual(["Setup", true]);

  for (const change of [
    { command: "bun install && curl https://example.invalid" },
    { runOnSettle: true },
    { async: true },
    { previewUrl: "https://example.invalid" },
  ]) {
    await share({ scripts: [{ ...setup, ...change }] });
    expect(await states()).toEqual([["Setup", false]]);
  }
  // Another action does not inherit it by taking over the name.
  await share({ scripts: [setup] });
  expect(await states()).toEqual([["Setup", true]]);
  expect(await call<boolean>("refuseAction", root, "Setup")).toBeTrue();
  expect(await states()).toEqual([["Setup", false]]);
});

test("an action that changed while it was being reviewed is not allowed", async () => {
  await share({ scripts: [setup, dev] });
  const { actions } = await read();
  await share({ scripts: [{ ...setup, command: "bun run other" }, dev] });
  await expect(allow(actions)).rejects.toThrow("changed in the meantime");
  await share({ scripts: [dev] });
  await expect(allow([actions[0]])).rejects.toThrow("changed in the meantime");
  expect(await states()).toEqual([["Dev", false]]);
  // Nor one that was never in the file.
  await expect(allow([{ ...actions[1], name: "Other" }])).rejects.toThrow("changed in the meantime");
});

test("a file with a mistake shares nothing and says why", async () => {
  for (const [config, problem] of [
    ["{", "w.json is not valid JSON."],
    ["[]", "w.json holds no settings."],
    [{ scripts: {} }, "w.json needs a list of up to 50 scripts."],
    [{ scripts: [setup, { name: "Dev" }] }, "w.json has a mistake in script 2 (Dev)."],
    [{ scripts: [null] }, "w.json has a mistake in script 1."],
    [{ scripts: [setup, setup] }, "Another script has the same name."],
    [{ scripts: [{ ...setup, command: "bun\u202E install" }] }, "It holds invisible characters."],
    [{ scripts: [{ ...setup, command: "a\nb" }] }, "w.json has a mistake in script 1 (Setup)."],
    [{ scripts: [{ ...dev, previewUrl: "http://example.com" }] }, "mistake in script 1 (Dev)."],
    [{ ignoreRepositories: "vendor" }, "w.json needs a list of folders in ignoreRepositories."],
    [{ iconPath: "logo.exe" }, "w.json needs the path of an image in iconPath."],
    [{ defaultThreadEnvMode: "remote" }, 'w.json needs "local" or "worktree"'],
    [{ worktreeSubmodules: true }, 'w.json needs "none", "top-level" or "recursive"'],
    [{ worktreeSparsePatternsPath: 1 }, "path of a file in worktreeSparsePatternsPath."],
    [" ".repeat(70_000), "w.json is larger than 64 KB."],
  ] as const) {
    await share(config);
    const found = await read();
    expect(found.actions).toEqual([]);
    expect(found.problem).toContain(problem);
  }
  await rm(join(root, "w.json"));
  const outside = join(project.profile, "outside");
  await mkdir(outside);
  await symlink(outside, join(root, "w.json"), "junction");
  expect((await read()).problem).toBe("w.json is not a regular file.");
  await expect(call("projectConfig", outside)).rejects.toThrow("Unknown project");
});

test("what the user set goes before what the repository suggests", async () => {
  await share({ defaultThreadEnvMode: "worktree", worktreeSubmodules: "top-level" });
  const effective = async (scope?: "device") => {
    const { device, projects, shared } = await call<PreferenceSnapshot>("preferences");
    const stored = { device, project: projects[root], shared: shared?.[root] };
    const { threadStart, worktreeSubmodules } = resolvePreferences(stored, scope);
    return [threadStart, worktreeSubmodules];
  };
  expect(await effective()).toEqual(["worktree", "top-level"]);
  expect(await effective("device")).toEqual(["checkout", "recursive"]);
  await call("preferences", "device", { threadStart: "checkout" });
  await call("preferences", "project", { worktreeSubmodules: "recursive" }, root);
  expect(await effective()).toEqual(["checkout", "recursive"]);
  await call("preferences", "device", { threadStart: null });
  expect(await effective()).toEqual(["worktree", "recursive"]);
});

test("the shared icon goes before a favicon, and never leaves the project", async () => {
  const svg = (name: string) => `<svg xmlns="http://www.w3.org/2000/svg"><title>${name}</title></svg>`;
  const shown = async () => {
    const url = await call<string | null>("projectImage", root);
    return url && /<title>(.*)<\/title>/.exec(atob(url.split(",")[1]))![1];
  };
  await Bun.write(join(root, "favicon.svg"), svg("favicon"));
  await Bun.write(join(root, "brand/logo.svg"), svg("logo"));
  await Bun.write(join(project.profile, "private.svg"), svg("private"));
  await share({ iconPath: "brand/logo.svg" });
  expect(await shown()).toBe("logo");
  for (const iconPath of ["brand/missing.svg", "../private.svg"]) {
    await share({ iconPath });
    expect(await shown()).toBe("favicon");
  }
});
