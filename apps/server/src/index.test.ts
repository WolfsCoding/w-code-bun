import { Database } from "bun:sqlite";
import { afterEach, beforeEach, test, expect, spyOn } from "bun:test";
import { createDevices } from "@w-code/devices/host";
import { Workspace } from "@w-code/workspace";
import * as agents from "@w-code/agents";
import { buildArgs } from "@w-code/agents/fixtures/args";
import { mkdir, realpath, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fixture } from "@w-code/testing/fixture";
import { startHost, assetPath } from ".";
import { parseExtension } from "@w-code/extensions";
import type { Info, WireEvent } from "@w-code/contracts";
import { appendReplyText, type ReplyText } from "@w-code/contracts/transcript";

let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
let root: string;
const assets = resolve(import.meta.dir, "../../../examples/frontend");
beforeEach(async () => {
  project = await fixture();
  root = await realpath(project.root);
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
  await host.close();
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
  expect((await api("read", [root, "../state.sqlite"])).status).toBe(400);
});
test("refuses every folder that is not a listed project or one of its worktrees", async () => {
  // Outside a repository the lookup of a foreign folder returns while Git still runs in the
  // project, and Windows then refuses to remove the fixture.
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
  expect((await api("read", [root, "src/project.ts"])).ok).toBeTrue();
  for (const workspace of [project.profile, resolve(root, "src"), "orbit", "", null, "src/project.ts"]) {
    const refused = await api("read", [workspace, "src/project.ts"]);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toBe("Unknown workspace");
  }
  expect((await api("read", "src/project.ts")).status).toBe(400);
  const job = { provider: "codex", access: "read-only", id: "outside", prompt: "hi" };
  for (const workspace of [undefined, project.profile]) {
    expect((await api("run", { ...job, workspace })).status).toBe(400);
    expect((await api("follow", { workspace, id: "outside", turnId: "a" })).status).toBe(400);
  }
  expect(await (await api("turns", [root, "outside"])).json()).toEqual([]);
});
test("custom frontend state is isolated on the same workspace", async () => {
  const other = startHost({ ...project, assets, frontend: assets });
  try {
    const info = (await (await api("init")).json()) as Info;
    expect(info.state.threads.length).toBe(5);
    expect(info.state.threads.every((thread) => thread.project === info.projects[0].id)).toBeTrue();
    const custom = (await (await api("init", [], other)).json()) as Info;
    expect(custom.projects).toEqual(info.projects);
    expect(custom.state.threads).toEqual([]);
    await api(
      "persist",
      [
        { ...info.state, threads: info.state.threads.slice(0, 2), theme: "light" },
        custom.projects.map((item) => item.id),
      ],
      other,
    );
    expect(await (await api("init", [], other)).json()).toMatchObject({
      state: { theme: "light", threads: [{}, {}] },
    });
    expect(((await (await api("init")).json()) as Info).state).toEqual(info.state);
  } finally {
    await other.close();
  }
});
test("Explorer only passes validated, existing workspace entries to desktop reveal", async () => {
  const revealed: string[] = [];
  const desktop = startHost({ ...project, assets, revealEntry: (path) => revealed.push(path) });
  try {
    expect((await api("revealEntry", [root, "src"], desktop)).ok).toBeTrue();
    expect((await api("revealEntry", [root, "../state.sqlite"], desktop)).status).toBe(400);
    expect((await api("revealEntry", [root, "missing"], desktop)).status).toBe(400);
    expect(revealed).toEqual([resolve(root, "src")]);
    expect(
      (
        await api(
          "changeEntry",
          [root, { kind: "delete", path: "../state.sqlite", directory: false }],
          desktop,
        )
      ).status,
    ).toBe(400);
  } finally {
    await desktop.close();
  }
});
test("copying a file takes the names a reply uses, and only existing files", async () => {
  const copied: string[] = [];
  const desktop = startHost({ ...project, assets, copyFile: (path) => copied.push(path) });
  try {
    expect((await (await api("init", [], desktop)).json()).copyFiles).toBeTrue();
    expect((await (await api("init")).json()).copyFiles).toBeFalse();
    for (const named of ["src/search.ts", resolve(root, "src/project.ts")])
      expect((await api("copyFile", [root, named], desktop)).ok).toBeTrue();
    for (const named of ["src", "missing.ts", "//127.0.0.1/share/a.ts"])
      expect((await api("copyFile", [root, named], desktop)).status).toBe(400);
    expect((await api("copyFile", [root, "src/search.ts"])).status).toBe(400);
    expect(copied).toEqual([resolve(root, "src/search.ts"), resolve(root, "src/project.ts")]);
  } finally {
    await desktop.close();
  }
});
test("the start folder joins the list and is reported once, and a custom frontend keeps its own list", async () => {
  const opened: string[] = [];
  const folder = resolve(project.profile, "atlas");
  await mkdir(folder);
  const atlas = { id: expect.any(String), root: await realpath(folder), name: "atlas" };
  const orbit = { id: expect.any(String), root, name: "orbit" };
  const desktop = startHost({
    ...project,
    assets,
    root: folder,
    chooseFolder: async () => undefined,
    openFrontend: async (target) => opened.push(target) > 0,
    openBuiltin: () => opened.push("builtin") > 0,
  });
  const custom = startHost({ ...project, assets, root: folder, frontend: assets });
  try {
    const first: Info = await (await api("init", [], desktop)).json();
    expect(first.projects).toEqual([orbit, atlas]);
    expect(first.startProject).toBe(first.projects[1].id);
    expect(first.desktop).toBeTrue();
    expect(first.state.threads).toHaveLength(5);
    const again: Info = await (await api("init", [], desktop)).json();
    expect(again.startProject).toBeUndefined();
    expect(again.projects).toEqual(first.projects);
    const plain: Info = await (await api("init")).json();
    expect(plain).toMatchObject({ desktop: false, startProject: plain.projects[0].id });
    expect(plain.projects).toEqual(first.projects);
    const own: Info = await (await api("init", [], custom)).json();
    expect(own.projects).toEqual([atlas]);
    expect(own.state.threads).toEqual([]);
    expect(await (await api("removeProject", [own.projects[0].id], custom)).json()).toBeTrue();
    expect(await (await api("projects", [], custom)).json()).toEqual([]);
    expect(await (await api("projects")).json()).toEqual(first.projects);

    expect(await (await api("openFrontend", [atlas.root], desktop)).json()).toBeTrue();
    expect(await (await api("openBuiltin", [], desktop)).json()).toBeTrue();
    expect(opened).toEqual([atlas.root, "builtin"]);
    expect(await (await api("openFrontend", [root])).json()).toBeFalse();
    expect(await (await api("openBuiltin")).json()).toBeFalse();
    expect(opened).toHaveLength(2);
  } finally {
    await custom.close();
    await desktop.close();
  }
});
test("runs separate threads, blocks duplicate turns and cancels one stream", async () => {
  const job = { workspace: root, provider: "codex", access: "read-only", id: "a", prompt: "stop" };
  const a = await api("run", job);
  expect((await api("run", job)).status).toBe(400);
  await expect((await api("run", { ...job, id: "b", prompt: "finished" })).text()).resolves.toContain(
    '"type":"end"',
  );
  expect(await (await api("cancel", ["a"])).json()).toBeTrue();
  expect(await a.text()).toContain("Stopped");
});
test("saturated turns queue before preparation and can be followed or stopped", async () => {
  await host.close();
  const started: string[] = [];
  const release = Promise.withResolvers<void>();
  host = startHost({
    ...project,
    assets,
    parallelTurns: 1,
    run: async ({ prompt }, emit) => {
      started.push(prompt);
      emit({ type: "text", value: prompt });
      if (prompt === "first") await release.promise;
    },
  });
  const job = (id: string) => ({
    workspace: root,
    id,
    turnId: id + "-turn",
    provider: "codex",
    access: "read-only",
    prompt: id,
    prepareWorkspace: true,
  });
  const first = events(await api("run", job("first")));
  await first.until((event) => event.type === "text");
  const queued: WireEvent = { type: "status", value: "queued" };
  const second = events(await api("run", job("second")));
  expect(await second.until(() => true)).toEqual(queued);
  const third = events(await api("run", job("third")));
  expect(await third.until(() => true)).toEqual(queued);
  const follow = events(await api("run", job("third")));
  expect(await follow.until(() => true)).toEqual(queued);
  expect(await (await api("cancel", ["second"])).json()).toBeTrue();
  expect(await second.until(() => true)).toMatchObject({ stoppedByUser: true });
  expect(started).toEqual(["first"]);
  release.resolve();
  await first.until((event) => event.type === "end");
  await third.until((event) => event.type === "end");
  await follow.until((event) => event.type === "end");
  expect(third.seen[1]).toEqual({ type: "status", value: "starting" });
  expect(follow.seen).toEqual(third.seen);
  expect(started).toEqual(["first", "third"]);
});

test("Stop ends a turn whose agent never lets go, and the thread takes the next one", async () => {
  await host.close();
  let late: Parameters<typeof agents.runAgent>[1];
  host = startHost({
    ...project,
    assets,
    run: async ({ prompt }, emit) => {
      emit({ type: "text", value: prompt });
      if (prompt === "never") {
        late = emit;
        await new Promise(() => {});
      }
      emit({ type: "output", step: "cmd", value: "latest" });
      late({ type: "output", step: "cmd", value: "stale" });
      late({ type: "usage", value: { input: 99, output: 4 } });
      emit({ type: "tool", value: { id: "cmd", name: "Run", status: "completed" } });
    },
  });
  const job = { workspace: root, provider: "codex", access: "read-only", id: "a" };
  const stuck = await api("run", { ...job, prompt: "never" });
  expect(await (await api("cancel", ["a"])).json()).toBeTrue();
  expect(await stuck.text()).toContain('"stoppedByUser":true');
  const next = await api("run", { ...job, prompt: "next" });
  const text = await next.text();
  expect(text).toContain('"type":"end"');
  expect(text).toContain('"output":"latest"');
  expect(await (await api("usage")).json()).toEqual([]);
}, 10_000);

test("startup failure after binding the listener releases the browser profile immediately", async () => {
  await host.close();
  const failure = Error("updater unavailable");
  expect(() =>
    startHost({
      ...project,
      assets,
      run: async () => {},
      browser: resolve(project.profile, "browser"),
      remote: {
        profile: project.profile,
        exec: async () => {
          throw Error("offline");
        },
        bind: { lan: "127.0.0.1", port: 0 },
      },
      get updates(): undefined {
        throw failure;
      },
    }),
  ).toThrow(failure);
  // A second host in the same process would share a leaked profile lock.
  using lock = new Database(project.database + ".lock");
  lock.run("BEGIN EXCLUSIVE");
});

test("close journals before aborting a hung provider and waits for device cleanup", async () => {
  await host.close();
  const devices = createDevices({ log: resolve(project.profile, "devices.log") });
  const done = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const reasons: unknown[] = [];
  let interrupted: unknown;
  let closes = 0;
  host = startHost({
    ...project,
    assets,
    devices: {
      ...devices,
      async close() {
        closes++;
        started.resolve();
        await done.promise;
        await devices.close();
      },
    },
    async run({ signal }, emit) {
      signal.addEventListener("abort", () => {
        reasons.push(signal.reason);
        const disk = new Database(project.database, { readonly: true });
        try {
          interrupted = disk.query("SELECT status FROM turns WHERE thread='hung'").get();
        } finally {
          disk.close();
        }
      });
      emit({ type: "status", value: "working" });
      await new Promise(() => {});
    },
  });
  const response = await api("run", {
    workspace: root,
    id: "hung",
    provider: "codex",
    access: "read-only",
    prompt: "stay",
  });
  const stream = response.text();
  const close = host.close();
  let finished = false;
  void close.then(() => {
    finished = true;
  });
  try {
    expect(host.close()).toBe(close);
    await started.promise;
    expect(reasons).toEqual(["closing"]);
    expect(interrupted).toEqual({ status: "interrupted" });
    expect(await stream).toContain("Interrupted when the workspace closed");
    expect(finished).toBeFalse();
    using lock = new Database(project.database + ".lock");
    expect(() => lock.run("BEGIN EXCLUSIVE")).toThrow("locked");
  } finally {
    done.resolve();
    await close;
  }
  expect(closes).toBe(1);
  expect(host.running).toBe(0);
});

test("a failing finalizer does not skip other resources or keep the profile locked", async () => {
  await host.close();
  const devices = createDevices({ log: resolve(project.profile, "devices.log") });
  const failed = startHost({
    ...project,
    assets,
    run: async () => {},
    devices: {
      ...devices,
      async close() {
        await devices.close();
        throw Error("device shutdown failed");
      },
    },
  });
  const close = failed.close();
  await expect(close).rejects.toThrow("device shutdown failed");
  expect(failed.close()).toBe(close);
  const lock = new Database(project.database + ".lock");
  try {
    lock.run("BEGIN EXCLUSIVE");
  } finally {
    lock.close();
  }
  host = startHost({ ...project, assets, run: async () => {} });
  expect((await api("projects")).ok).toBeTrue();
});

test("a turn that cannot be recorded fails by itself, and the host goes on", async () => {
  await host.close();
  host = startHost({
    ...project,
    assets,
    run: ({ prompt, signal }, emit) =>
      new Promise((done, stop) => {
        signal.addEventListener("abort", () => stop(Error("Aborted")), { once: true });
        // Agents also report from timers, where nobody catches what they throw.
        setTimeout(() => {
          emit({ type: "text", value: prompt });
          if (prompt === "next") done();
        });
      }),
  });
  const disk = new Database(project.database);
  disk.exec(`CREATE TRIGGER full BEFORE INSERT ON turnEvents WHEN NEW.payload LIKE '%too much%'
    BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END`);
  disk.close();
  const job = { workspace: root, provider: "codex", access: "read-only", id: "a" };
  const failed = await (await api("run", { ...job, prompt: "too much" })).text();
  expect(failed).toContain('"value":"database or disk is full"');
  expect(failed).not.toContain("stoppedByUser");
  const next = await api("run", { ...job, prompt: "next" });
  expect(await next.text()).toContain('"type":"end"');
});
test("an attached folder is one that exists, and a turn gets the folders of its thread", async () => {
  const lib = resolve(project.profile, "lib");
  await mkdir(lib);
  const folder = await realpath(lib);
  expect(await (await api("attachFolder", [root, lib])).json()).toBe(folder);
  for (const path of [undefined, "lib", resolve(root, "missing"), resolve(root, "src/project.ts")])
    expect((await api("attachFolder", [root, path])).status).toBe(400);

  let answer: string | undefined = lib;
  const asked: string[] = [];
  const got: (string[] | undefined)[] = [];
  const desktop = startHost({
    ...project,
    assets,
    run: async (input) => void got.push(input.folders),
    chooseFolder: async (startIn) => {
      asked.push(startIn);
      return answer;
    },
  });
  try {
    // With a native dialog, the page cannot name a folder itself.
    expect(await (await api("attachFolder", [root, project.profile], desktop)).json()).toBe(folder);
    answer = undefined;
    expect(await (await api("attachFolder", [root], desktop)).json()).toBeNull();
    expect(asked).toEqual([root, root]);

    const job = { workspace: root, provider: "claude", access: "read-only", id: "a", prompt: "hi" };

    await (await api("run", { ...job, folders: [folder] }, desktop)).text();
    expect(got).toEqual([[folder, resolve(project.profile, "attachments")]]);
    for (const folders of [["lib"], folder, [1]])
      expect((await api("run", { ...job, folders }, desktop)).status).toBe(400);
  } finally {
    await desktop.close();
  }
});
test("a saved secret is a file in the profile that only its path names", async () => {
  const path: string = await (await api("saveSecret", ["s3cret"])).json();
  expect(dirname(path)).toBe(resolve(project.profile, "secrets"));
  expect(await Bun.file(path).text()).toBe("s3cret");
  expect((await api("saveSecret", [""])).status).toBe(400);
});
test("queued follow-ups return with their thread after a restart and start no turn", async () => {
  const info: Info = await (await api("init")).json();
  const [first] = info.state.threads;
  first.queue = [
    { id: "q1", text: "Run the tests" },
    { id: "q2", text: "Then read it", attachments: [{ name: root, folder: true }] },
  ];
  first.queueHeld = true;
  expect(await (await api("persist", [info.state, [info.projects[0].id]])).json()).toBeTrue();
  await host.close();
  host = startHost({ ...project, assets });
  const again: Info = await (await api("init")).json();
  expect(again.state.threads.filter((thread) => thread.queue?.length)).toEqual([
    expect.objectContaining({ id: first.id, queue: first.queue, queueHeld: true }),
  ]);
  expect(again.activeTurns).toEqual([]);
  expect(await (await api("turns", [root, first.id])).json()).toEqual([]);
});
test("live tool bursts arrive before the next reply and match the journal across pages", async () => {
  await host.close();
  const resume = Promise.withResolvers<void>();
  const step = (i: number) => ({ id: String(i), name: "Read", detail: "file-" + i });
  host = startHost({
    ...project,
    assets,
    run: async (_, emit) => {
      for (let i = 0; i < 510; i++) emit({ type: "tool", value: { ...step(i), status: "running" } });
      await resume.promise;
      emit({ type: "text", value: "Checking" });
      for (let i = 0; i < 510; i++)
        emit({ type: "tool", value: { ...step(i), status: "completed", output: "文".repeat(150) } });
    },
  });
  const key = { workspace: root, id: "burst", turnId: "tools" };
  const live = events(
    await api("run", { ...key, provider: "codex", access: "read-only", prompt: "read" }),
  );
  try {
    await live.until((event) => event.type === "tool" && event.value.id === "509");
  } finally {
    resume.resolve();
  }
  await live.until((event) => event.type === "end");
  const replay = (await (await api("follow", key)).text()).trim().split("\n");
  expect(live.seen.filter((event) => event.type === "tool")).toHaveLength(1020);
  expect(replay.map((line) => JSON.parse(line))).toEqual(live.seen);
});
test("provider JSONL, live text, follow and reopened journals agree on the final answer", async () => {
  await host.close();
  const fake = resolve(import.meta.dir, "../../../packages/agents/src/fixtures/fake-cli.ts");
  host = startHost({
    ...project,
    assets,
    run: (input, emit) =>
      agents.runAgentWith(input, emit, [process.execPath, fake, input.provider, "messages"]),
  });
  const examples = [
    {
      provider: "codex",
      text: "final_answer",
      prior: { stepIndex: 0, text: "commentary", commentary: true },
    },
    { provider: "claude", text: "Next\n\nblock", prior: { stepIndex: 0, text: "First second" } },
  ];
  for (const { provider, text, prior } of examples) {
    const key = { workspace: root, id: provider, turnId: "messages" };
    const stream = await (
      await api("run", { ...key, provider, access: "read-only", prompt: "hi", userText: "hi" })
    ).text();
    expect(await (await api("follow", key)).text()).toBe(stream);
    let reply: ReplyText = { text: "" };
    for (const line of stream.trim().split("\n")) {
      const event: agents.AgentEvent = JSON.parse(line);
      if (event.type === "text") reply = appendReplyText(reply, event);
    }
    expect(reply).toMatchObject({ text, answerStepIndex: 0, workMessages: [prior] });
  }
  await host.close();
  host = startHost({ ...project, assets });
  const info: Info = await (await api("init")).json();
  for (const { provider, text, prior } of examples) {
    const thread = info.state.threads.find((t) => t.id === provider)!;
    expect(thread.project).toBe(info.projects[0].id);
    expect(thread.messages.at(-1)).toMatchObject({
      role: "assistant",
      text,
      answerStepIndex: 0,
      workMessages: [prior],
    });
  }
});
// Reads a turn's stream up to the first event that matches.
function events(response: Response) {
  const lines = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const seen: WireEvent[] = [];
  let buffer = "";
  async function until(matches: (event: WireEvent) => boolean) {
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) {
        const { value, done } = await lines.read();
        if (done) throw Error("The stream ended first");
        buffer += value;
        continue;
      }
      const event: WireEvent = JSON.parse(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      seen.push(event);
      if (matches(event)) return event;
    }
  }
  return { seen, until };
}
test("a thread cut short by a close goes on, but not one that waits for the user or with the setting off", async () => {
  await host.close();
  host = startHost({
    ...project,
    assets,
    run: async (input, emit) => {
      const stopped = new Promise<void>((done) =>
        input.signal.addEventListener("abort", () => done(), { once: true }),
      );
      emit({ type: "session", value: "session-" + input.prompt });
      emit({ type: "status", value: "running" });
      if (input.prompt === "ask")
        await Promise.race([input.ask?.({ id: "r", name: "Bash", detail: "bun test" }), stopped]);
      input.signal.throwIfAborted();
      emit({ type: "text", value: "Working" });
      await stopped;
    },
  });
  const { state }: Info = await (await api("init")).json();
  const [works, asks] = state.threads;
  for (const [thread, prompt, type] of [
    [works, "work", "text"],
    [asks, "ask", "approval"],
  ] as const) {
    const { id, provider, access } = thread;
    const turn = { workspace: root, id, turnId: "cut", provider, access, prompt, userText: prompt };
    await events(await api("run", turn)).until((event) => event.type === type);
  }
  await host.close();
  host = startHost({ ...project, assets });
  const again: Info = await (await api("init")).json();
  expect(again.cutShort).toEqual([works.id]);
  await api("preferences", ["device", { continueAfterRestart: false }]);
  const off: Info = await (await api("init")).json();
  expect(off.cutShort).toEqual([]);
});
test("a steer reaches the running Claude turn, is journaled where it was sent and adds no usage row", async () => {
  await host.close();
  const fake = resolve(import.meta.dir, "../../../packages/agents/src/fixtures/fake-cli.ts");
  host = startHost({
    ...project,
    assets,
    run: (input, emit) =>
      agents.runAgentWith(input, emit, [
        process.execPath,
        fake,
        input.provider,
        input.provider === "claude" ? "steer-late" : "hang",
      ]),
  });
  const key = { workspace: root, id: "steered", turnId: "turn-1" };
  const attachments = [{ name: "notes.md", text: "four wide" }];
  const first = {
    text: "Use tabs",
    prompt: 'Use tabs\n\nAttached file "notes.md":\nfour wide',
    attachments,
  };
  const second = { text: "Then lint", prompt: "Then lint" };
  expect(await (await api("steer", ["steered", first])).json()).toBeFalse();
  expect((await api("steer", ["steered", { text: " ", prompt: "x" }])).status).toBe(400);
  const job = { ...key, provider: "claude", access: "approval-required", prompt: "hi", userText: "hi" };
  const turn = events(await api("run", job));
  await turn.until((event) => event.type === "text");
  expect(await (await api("steer", ["steered", first])).json()).toBeTrue();
  // Claude answers it in a further turn, which asks before it edits. The run stays open,
  // takes another message and gets the answer.
  const asked = await turn.until((event) => event.type === "approval");
  expect(await (await api("steer", ["steered", second])).json()).toBeTrue();
  const request = asked.type === "approval" && asked.value.id;
  expect(await (await api("respond", ["steered", request, { allow: true }])).json()).toBeTrue();
  await turn.until((event) => event.type === "end");
  expect(await (await api("steer", ["steered", second])).json()).toBeFalse();
  const kinds = turn.seen.flatMap((event) =>
    event.type === "text" || event.type === "steer" || event.type === "usage" ? [event] : [],
  );
  // The provider read the attached file. The journal keeps the typed text and the file apart.
  expect(kinds).toEqual([
    { type: "text", value: "Answer to hi", startsMessage: true },
    { type: "steer", value: "Use tabs", attachments },
    { type: "usage", value: { input: 10, output: 5 } },
    { type: "steer", value: "Then lint" },
    {
      type: "text",
      value: "\n\nAnswer to " + first.prompt + " and Then lint, edit made",
      startsMessage: true,
    },
    { type: "usage", value: { input: 30, output: 12 } },
  ]);
  const replay = (await (await api("follow", key)).text()).trim().split("\n");
  expect(replay.map((line) => JSON.parse(line))).toEqual(turn.seen);
  expect(await (await api("usage")).json()).toEqual([
    expect.objectContaining({ thread: "steered", turn: "turn-1", input: 30, output: 12 }),
  ]);

  const codex = events(
    await api("run", { ...key, id: "codex", provider: "codex", access: "read-only", prompt: "hi" }),
  );
  await codex.until((event) => event.type === "status" && event.value === "running");
  expect(await (await api("steer", ["codex", first])).json()).toBeTrue();
  await codex.until((event) => event.type === "steer");
  expect(await (await api("cancel", ["codex"])).json()).toBeTrue();
  await codex.until((event) => event.type === "error");

  await host.close();
  host = startHost({ ...project, assets });
  const info: Info = await (await api("init")).json();
  expect(info.state.threads.find((thread) => thread.id === "steered")!.messages.at(-1)).toMatchObject({
    role: "assistant",
    text: "Answer to " + first.prompt + " and Then lint, edit made",
    usage: { input: 30, output: 12 },
    workMessages: [
      { stepIndex: 0, text: "Answer to hi" },
      { stepIndex: 0, text: "Use tabs", steer: true },
      // Sent while the edit waited for its approval.
      { stepIndex: 1, text: "Then lint", steer: true },
    ],
  });
});
test("initialization suspended across shutdown stops before reading the closed database", async () => {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const lookup = spyOn(agents, "availableProviders").mockImplementation(async () => {
    started.resolve();
    await resume.promise;
    return { codex: false, claude: false };
  });
  try {
    const request = api("init");
    await started.promise;
    const stopped = host.close();
    resume.resolve();
    const response = await request;
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Workspace closed");
    await stopped;
  } finally {
    resume.resolve();
    lookup.mockRestore();
  }
});
test("a branch is not switched under a running turn", async () => {
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", "-c", "user.name=a", "-c", "user.email=a@example.invalid", ...args], {
      cwd: root,
    });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "Start");
  const create = [root, { kind: "create", name: "next" }];
  const job = { workspace: root, provider: "codex", access: "read-only", id: "a", prompt: "stop" };
  const turn = await api("run", job);
  const refused = await api("branchAction", create);
  expect([refused.status, await refused.text()]).toEqual([
    400,
    "An agent is working in this folder. Try again when it is done.",
  ]);
  await api("cancel", ["a"]);
  await turn.text();
  expect((await api("branchAction", create)).ok).toBeTrue();
  expect(git("branch", "--show-current").stdout.toString().trim()).toBe("next");
});
test("closing the workspace delivers the recorded interruption to a reconnected client", async () => {
  const ids = { workspace: root, id: "shutdown", turnId: "active" };
  const original = await api("run", { ...ids, provider: "codex", access: "read-only", prompt: "stop" });
  const follower = await api("follow", ids);
  const received = Promise.all([follower.text(), original.text()]);
  host.close();
  for (const stream of await received) {
    const events = stream
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events.map((event) => event.type)).toEqual(["status", "error"]);
    expect(events[1].value).toContain("Interrupted when the workspace closed");
  }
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
    workspace: root,
    id: "detach",
    turnId: "write",
    provider: "codex",
    access: "full-access",
    prompt: "stop",
    userText: "change",
  });
  const reader = run.body!.getReader();
  await reader.read();
  await reader.cancel();
  await Bun.write(resolve(cwd, path), "Stopped change");
  const info: Info = await (await api("init")).json();
  expect(info.activeTurns).toMatchObject([{ id: "write", thread: "detach", workspace: root }]);
  const follow = { workspace: root, id: "detach", turnId: "write" };
  expect((await api("follow", follow, host, { authorization: "wrong" })).status).toBe(403);
  expect((await api("follow", { ...follow, id: "wrong" })).status).toBe(400);
  const first = await api("follow", follow);
  const detached = first.body!.getReader();
  expect(new TextDecoder().decode((await detached.read()).value)).toContain("working");
  await detached.cancel();
  const reconnected = await api("follow", follow);
  expect(await (await api("cancel", ["detach"])).json()).toBeTrue();
  const received = await reconnected.text();
  const events = received
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(events.map((event) => event.type)).toEqual(["status", "error"]);
  expect(events[1].value).toBe("Stopped");
  expect(events[1].stoppedByUser).toBeTrue();
  expect(events[1].startedAt).toBe(info.activeTurns![0].started);
  expect(events[1].finishedAt).toBeGreaterThanOrEqual(events[1].startedAt);
  expect(await (await api("follow", follow)).text()).toBe(received);
  const [change] = await (await api("turnChanges", [root, "detach", "write"])).json();
  expect(change.before).toBe(original);
  expect(change.after).toBe("Stopped change");
  expect((await api("restoreFile", [root, "detach", "write", path])).status).toBe(400);
  expect(await Bun.file(resolve(cwd, path)).text()).toBe("Stopped change");
  expect((await api("restoreCheckpoint", [root, "detach", "write", path, "before"])).ok).toBeTrue();
  expect(await Bun.file(resolve(cwd, path)).text()).toBe(original);
  expect((await (await api("turnChanges", [root, "detach", "write"])).json())[0].restored).toBeTrue();
  expect((await api("restoreCheckpoint", [root, "detach", "write", path, "after"])).ok).toBeTrue();
  expect(await Bun.file(resolve(cwd, path)).text()).toBe("Stopped change");
});
test("first-turn preparation checks the actual checkout and prevents provider launch after replacement", async () => {
  const job = {
    workspace: root,
    id: "fresh",
    turnId: "a",
    prepareWorkspace: true,
    prompt: "answer",
    provider: "codex",
    access: "read-only",
  };
  const events = async (turnId: string, prepareWorkspace = true) =>
    (await (await api("run", { ...job, turnId, prepareWorkspace })).text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const started = await events("first");
  expect(started[1].value.output).toBe("Workspace preparation completed.");
  expect(started.slice(0, 2).map((event) => [event.value.name, event.value.status])).toEqual([
    ["Preparing workspace", "running"],
    ["Preparing workspace", "completed"],
  ]);
  expect((await events("second", false)).map((event) => event.type)).toEqual(["status", "text", "end"]);
  await rename(project.root, resolve(project.profile, "previous-checkout"));
  await mkdir(project.root);
  const failed = await events("replacement");
  expect(failed.map((event) => event.type)).toEqual(["tool", "tool", "error"]);
  expect(failed[1].value.status).toBe("failed");
  expect(failed[1].value.name).toBe("Workspace preparation failed");
  expect(failed[1].value.detail).toBe(failed[2].value);
  expect(failed[2].value).toContain("Workspace directory changed");
});
test("cancelling while reading the initial checkpoint records cancellation without spawning the provider", async () => {
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: project.root }).exitCode).toBe(0);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const read = Workspace.prototype.readCheckpointBatch;
  const blocked = spyOn(Workspace.prototype, "readCheckpointBatch").mockImplementation(async function (
    this: Workspace,
    paths: string[],
  ) {
    started.resolve();
    await resume.promise;
    return read.call(this, paths);
  });
  try {
    const request = api("run", {
      workspace: root,
      id: "preflight",
      turnId: "initial",
      provider: "codex",
      access: "full-access",
      prepareWorkspace: true,
      prompt: "answer",
    });
    await started.promise;
    expect(await (await api("cancel", ["preflight"])).json()).toBeTrue();
    resume.resolve();
    const events = (await (await request).text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events.map((e) => e.type)).toEqual(["tool", "tool", "error"]);
    expect(events[1].value).toMatchObject({
      name: "Workspace preparation cancelled",
      status: "interrupted",
    });
    expect(events[2].value).toBe("Stopped");
  } finally {
    resume.resolve();
    blocked.mockRestore();
  }
});
test("a rewound Claude thread resumes at the kept assistant message and stays rewound after reopening", async () => {
  await host.close();
  const calls: string[][] = [];
  const run: NonNullable<Parameters<typeof startHost>[0]["run"]> = async (input, emit) => {
    calls.push(buildArgs(input));
    emit({ type: "session", value: "sess-1" });
    if (input.prompt === "exit") throw Error("Provider exited with code 1");
    emit({ type: "cursor", value: "tool-" + calls.length });
    emit({ type: "text", value: "Reply " + calls.length });
    emit({ type: "cursor", value: "head-" + calls.length });
  };
  host = startHost({ ...project, assets, run });
  const job = {
    workspace: root,
    id: "rewind",
    provider: "claude",
    access: "read-only",
    prompt: "hi",
    userText: "hi",
  };
  const send = async (turnId: string, session: object) => {
    const stream = await (await api("run", { ...job, ...session, turnId })).text();
    expect(stream).not.toContain("cursor");
    expect(await (await api("follow", { workspace: root, id: job.id, turnId })).text()).toBe(stream);
    return JSON.parse(stream.trim().split("\n").at(-1)!);
  };
  expect(await send("one", {})).toMatchObject({ type: "end", messageRecorded: true });
  await send("two", { sessionId: "sess-1" });
  await send("three", { sessionId: "sess-1" });
  const rewind = async (...args: unknown[]) =>
    (await api("rewindThread", [root, job.id, ...args])).json();
  expect(await rewind("two", false, { turns: ["two", "three"], sessionId: "sess-1" })).toEqual({
    removed: [],
    resumeSessionAt: "head-1",
  });
  // The provider started and exited before it wrote a message. Its final event must not
  // tell the client that the session has moved past the rewind point.
  const pinned = { sessionId: "sess-1", resumeSessionAt: "head-1" };
  const exited = await send("exited", { ...pinned, prompt: "exit" });
  expect(exited).toMatchObject({ type: "error", value: "Provider exited with code 1" });
  expect(exited.messageRecorded).toBeUndefined();
  expect(await send("four", pinned)).toMatchObject({ type: "end", messageRecorded: true });
  for (const sent of calls.slice(3))
    expect(sent.slice(-4)).toEqual(["--resume", "sess-1", "--resume-session-at", "head-1"]);
  // A failed newest kept turn has no message that is safe to resume at.
  await send("last", { sessionId: "sess-1" });
  expect(await rewind("last", false, { turns: ["last"], sessionId: "sess-1" })).toMatchObject({
    resumeSessionAt: "head-5",
  });
  expect(await rewind("four", false, { turns: ["four"], sessionId: "sess-1" })).toEqual({ removed: [] });
  // Nothing precedes the first message, so the next request starts a new session.
  expect(await rewind("one", false, { turns: ["one", "exited"], sessionId: "sess-1" })).toEqual({
    removed: [],
  });
  await send("five", {});
  expect(calls.at(-1)!.join(" ")).not.toMatch(/--resume/);
  const unsafe = await api("run", { ...job, turnId: "six", sessionId: "s", resumeSessionAt: "a b" });
  expect(await unsafe.text()).toContain("Unsafe argument");

  await host.close();
  host = startHost({ ...project, assets });
  const info: Info = await (await api("init")).json();
  const thread = info.state.threads.find((t) => t.id === job.id)!;
  expect(thread.messages.flatMap((m) => (m.role === "user" ? m.turnId : []))).toEqual(["five", "six"]);
  const turns: { id: string; status: string }[] = await (await api("turns", [root, job.id])).json();
  expect(turns.filter((turn) => turn.status === "rolled_back").map((turn) => turn.id)).toEqual([
    "last",
    "four",
    "exited",
    "three",
    "two",
    "one",
  ]);
});
test("a turn runs in a permission mode or read-only, and saved threads leave the retired modes", async () => {
  const seen: string[] = [];
  const other = startHost({
    ...project,
    assets,
    run: async (input, emit) => {
      seen.push(input.access);
      emit({ type: "text", value: "ok" });
    },
  });
  try {
    const modes = ["approval-required", "auto-accept-edits", "auto", "full-access", "read-only"];
    for (const access of modes) {
      const job = { workspace: root, id: access, provider: "claude", prompt: "hi", access };
      expect(await (await api("run", job, other)).text()).toContain('"end"');
    }
    expect(seen).toEqual(modes);
    for (const access of ["workspace-write", "bypassPermissions", undefined]) {
      const job = { workspace: root, id: "retired", provider: "claude", prompt: "hi", access };
      expect((await api("run", job, other)).status).toBe(400);
    }
    const info = (await (await api("init", [], other)).json()) as Info;
    const loaded = info.projects.map((item) => item.id);
    // The turns above left threads of their own. These are the saved ones.
    const saved = info.state.threads.filter((thread) => !modes.includes(thread.id));
    Object.assign(saved[0], { provider: "codex", access: "workspace-write" });
    Object.assign(saved[1], { provider: "claude", access: "workspace-write" });
    Object.assign(saved[2], { provider: "codex", access: "read-only" });
    await api("persist", [info.state, loaded], other);
    const reopened = (await (await api("init", [], other)).json()) as Info;
    const again = saved.map((old) => reopened.state.threads.find((thread) => thread.id === old.id)!);
    expect(again.slice(0, 4).map((thread) => thread.access)).toEqual([
      "auto-accept-edits",
      "approval-required",
      "approval-required",
      "full-access",
    ]);
    expect((await api("preferences", ["device", { defaultAccess: "auto" }], other)).ok).toBeTrue();
    expect(
      (await api("preferences", ["project", { defaultAccess: "approval-required" }, loaded[0]], other))
        .ok,
    ).toBeTrue();
    expect(
      (await api("preferences", ["project", { defaultAccess: "auto" }, "/not-listed"], other)).status,
    ).toBe(400);
    expect((await api("preferences", ["device", { defaultAccess: "read-only" }], other)).status).toBe(
      400,
    );
  } finally {
    await other.close();
  }
});
