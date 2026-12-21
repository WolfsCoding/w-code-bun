import { afterEach, beforeEach, test, expect } from "bun:test";
import { mkdir, realpath, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fixture } from "../../scripts/fixture";
import { startHost, assetPath } from "./index";
import { parseExtension } from "../extensions";
import type { Info } from "../protocol";

let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
const assets = resolve(import.meta.dir, "../../examples/frontend");
beforeEach(async () => {
  project = await fixture();
  host = startHost({
    ...project,
    assets,
    run: async (input, emit) => {
      emit({ type: "status", value: "working" });
      if (input.prompt === "stop")
        await new Promise<void>((r) =>
          input.signal.addEventListener("abort", () => r(), { once: true }),
        );
      input.signal.throwIfAborted();
      emit({ type: "text", value: input.prompt });
    },
  });
});
afterEach(async () => {
  host.close();
  await rm(project.profile, { recursive: true, force: true });
});
function api(name: string, args: unknown = [], target = host, extra: Record<string, string> = {}) {
  return fetch(target.origin + "/api/" + name, {
    method: "POST",
    headers: {
      origin: target.origin,
      authorization: "Bearer " + new URL(target.url).hash.slice(1),
      ...extra,
    },
    body: JSON.stringify(args),
  });
}
test("rejects foreign requests, invalid credentials, inherited methods and asset escapes", async () => {
  expect((await api("init", [], host, { origin: "http://other.invalid" })).status).toBe(403);
  expect((await api("init", [], host, { origin: "null" })).status).toBe(403);
  expect(
    (await api("init", [], host, { origin: "null", "sec-fetch-site": "same-origin" })).ok,
  ).toBeTrue();
  expect((await api("init", [], host, { authorization: "wrong" })).status).toBe(403);
  expect((await api("toString")).status).toBe(400);
  expect(() => assetPath(assets, "../../package.json")).toThrow();
  expect((await api("read", ["../state.sqlite"])).status).toBe(400);
});
test("custom frontend state is isolated on the same workspace", async () => {
  const other = startHost({ ...project, assets, stateKey: JSON.stringify([project.root, assets]) });
  try {
    const info = (await (await api("init")).json()) as Info;
    expect(info.state?.threads.length).toBe(5);
    expect(((await (await api("init", [], other)).json()) as Info).state).toBeNull();
    await api("persist", [{ ...info.state, theme: "light" }], other);
    expect(((await (await api("init")).json()) as Info).state?.theme).toBe("midnight");
  } finally {
    other.close();
  }
});
test("Explorer only passes validated, existing workspace entries to desktop reveal", async () => {
  const revealed: string[] = [];
  const desktop = startHost({ ...project, assets, revealEntry: (path) => revealed.push(path) });
  try {
    expect((await api("revealEntry", ["src"], desktop)).ok).toBeTrue();
    expect((await api("revealEntry", ["../state.sqlite"], desktop)).status).toBe(400);
    expect((await api("revealEntry", ["missing"], desktop)).status).toBe(400);
    expect(revealed).toEqual([resolve(project.root, "src")]);
    expect(
      (
        await api(
          "changeEntry",
          [{ kind: "delete", path: "../state.sqlite", directory: false }],
          desktop,
        )
      ).status,
    ).toBe(400);
  } finally {
    desktop.close();
  }
});
test("only the bundled desktop can list and activate saved local projects", async () => {
  const opened: unknown[] = [];
  const openRecent = (root: string, create: boolean) => opened.push([root, create]);
  const folder = resolve(project.profile, "atlas");
  await mkdir(folder);
  const desktop = startHost({ ...project, assets, root: folder, openRecent, newThread: true });
  const custom = startHost({
    ...project,
    assets,
    root: folder,
    openRecent,
    stateKey: JSON.stringify([folder, assets]),
  });
  try {
    const root = await realpath(project.root);
    expect((await (await api("init", [], desktop)).json()).newThread).toBeTrue();
    expect((await (await api("init", [], desktop)).json()).newThread).toBeFalse();
    const info = (await (await api("init")).json()) as Info;
    info.state!.threads[0].settled = true;
    info.state!.threads[0].createdAt = 1;
    await api("persist", [info.state]);
    await api("persist", [info.state], custom);
    expect(await (await api("recentProjects", [], desktop)).json()).toEqual([
      {
        name: "orbit",
        root,
        count: 4,
        createdAt: 1,
        updatedAt: Math.max(...info.state!.threads.map((t) => t.updated)),
      },
    ]);
    for (const target of [host, custom]) {
      expect(await (await api("recentProjects", [], target)).json()).toEqual([]);
      expect((await api("openRecent", [root, false], target)).status).toBe(400);
    }
    expect((await api("openRecent", [project.profile, false], desktop)).status).toBe(400);
    expect((await api("openRecent", [root, true], desktop)).ok).toBeTrue();
    expect(opened).toEqual([[root, true]]);
  } finally {
    custom.close();
    desktop.close();
  }
});
test("runs separate threads, blocks duplicate turns and cancels one stream", async () => {
  const job = { provider: "codex", access: "read-only", id: "a", prompt: "stop" };
  const a = await api("run", job);
  expect((await api("run", job)).status).toBe(400);
  await expect((await api("run", { ...job, id: "b", prompt: "finished" })).text()).resolves.toContain(
    '"type":"end"',
  );
  expect(await (await api("cancel", ["a"])).json()).toBeTrue();
  expect(await a.text()).toContain("Stopped");
});
test("manifest accepts a prompt only and strips extraneous keys", async () => {
  const sample = await Bun.file(resolve(assets, "../explain.json")).json();
  const ext = parseExtension(JSON.stringify({ ...sample, exec: "never run" }));
  expect(ext.id).toBe("local.explain");
  expect(ext).not.toHaveProperty("exec");
  expect(() => parseExtension('{"kind":"script"}')).toThrow();
});
test("a detached browser does not stop a turn, explicit stop captures its writes", async () => {
  const cwd = project.root;
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd }).exitCode).toBe(0);
  const path = "src/search.ts";
  const original = await Bun.file(resolve(cwd, path)).text();
  const run = await api("run", {
    id: "detach",
    turnId: "write",
    provider: "codex",
    access: "workspace-write",
    prompt: "stop",
    userText: "change",
  });
  const reader = run.body!.getReader();
  await reader.read();
  await reader.cancel();
  await Bun.write(resolve(cwd, path), "Stopped change");
  const info: Info = await (await api("init")).json();
  expect(info.activeTurns?.map((t) => t.id)).toEqual(["write"]);
  expect(await (await api("cancel", ["detach"])).json()).toBeTrue();
  for (let i = 0; i < 100; i++) {
    const [turn] = await (await api("turns", ["detach"])).json();
    if (turn.status !== "running") break;
    await Bun.sleep(20);
  }
  const [change] = await (await api("turnChanges", ["detach", "write"])).json();
  expect(change.before).toBe(original);
  expect(change.after).toBe("Stopped change");
  expect((await api("restoreFile", ["detach", "write", path])).ok).toBeTrue();
  expect(await Bun.file(resolve(cwd, path)).text()).toBe(original);
});
