import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "@w-code/server";
import type { Info, Thread } from "@w-code/contracts";
import type { AccessReply, GuestAction, GuestReply, GuestThread, PairReply } from "./types";

let folder = "";
let root = "";
let host: ReturnType<typeof startHost>;
let gateway = "";
let clock = Date.now();
let project = "";
let prompts: string[] = [];
let finish = () => {};
const day = 24 * 3600_000;

const start = () =>
  startHost({
    root,
    assets: join(folder, "web"),
    database: join(folder, "profile/state.sqlite"),
    terminal: true,
    remote: {
      profile: join(folder, "profile"),
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
      now: () => clock,
      bind: { lan: "127.0.0.1", port: 0 },
    },
    run: async ({ prompt }, emit) => {
      prompts.push(prompt);
      emit({ type: "session", value: "provider-session" });
      emit({
        type: "tool",
        value: { id: "1", name: "Bash", detail: "cat C:/private", status: "done" } as never,
      });
      emit({ type: "text", value: "Half an answer" });
      await new Promise<void>((resolve) => (finish = resolve));
    },
  });
async function local(method: string, ...args: unknown[]) {
  const response = await fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(method === "run" ? args[0] : args),
  });
  if (!response.ok) throw Error(await response.text());
  return method === "run" ? response : response.json();
}
const guests = (action: GuestAction): Promise<GuestReply> => local("guests", action);
const post = (path: string, body: unknown, token?: string, headers = {}) =>
  fetch(gateway + path, {
    method: "POST",
    headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
async function share(change: Partial<Extract<GuestAction, { type: "share" }>> = {}) {
  const reply = await guests({ type: "share", thread: "shared", hours: 24, messages: false, ...change });
  return {
    link: reply.links[0],
    secret: new URL(reply.urls![0].url).hash.slice(1),
    url: reply.urls![0].url,
  };
}
async function join_(secret: string): Promise<string> {
  const response = await post("/guest/join", { secret });
  expect(response.status).toBe(200);
  return (await response.json()).token;
}
const view = async (token: string): Promise<GuestThread> =>
  (await post("/guest/thread", {}, token)).json();
const thread = (id: string, text: string): Thread => ({
  id,
  project,
  title: "Thread " + id,
  provider: "claude",
  model: "opus",
  access: "full-access",
  sessionId: "secret-session",
  settled: false,
  pinned: false,
  updated: 1,
  messages: [
    { role: "user", text, turnId: "t" + id },
    {
      role: "assistant",
      text: "Answer to " + text,
      turnId: "t" + id,
      finishedAt: 1,
      steps: [{ id: "1", name: "Bash", detail: "cat ~/.ssh/id", output: "step-output" } as never],
      files: ["private/file.ts"],
      workMessages: [{ stepIndex: 0, text: "Looking" }],
    },
    { role: "error", text: "Failed for ada@example.com", turnId: "e" + id },
  ],
  tabs: ["private/tab.ts"],
  active: "",
  draft: "unsent draft",
  queue: [{ id: "q", text: "queued text" }],
  folders: ["C:/private"],
});
async function save(threads: Thread[]) {
  const info: Info = await local("init");
  await local("persist", { ...info.state, threads }, [project]);
}

beforeEach(async () => {
  clock = Date.now();
  prompts = [];
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), "wcb-guests-")));
  root = join(folder, "orbit");
  mkdirSync(root);
  mkdirSync(join(folder, "profile"));
  await Bun.write(join(folder, "web/index.html"), "<title>W</title>");
  await Bun.write(join(folder, "web/guest/index.html"), "<title>Guest</title>");
  host = start();
  await local("preferences", "device", {guestSharingEnabled:true});
  const access: AccessReply = await local("access", { type: "network", mode: "lan" });
  gateway = access.endpoints[0].url;
  project = ((await local("init")) as Info).projects[0].id;
  await save([thread("shared", "shared words"), thread("other", "other words")]);
});
afterEach(async () => {
  finish();
  await host.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("disabling Labs guest links revokes all sessions and blocks new links", async () => {
  const token = await join_((await share()).secret);
  await local("preferences", "device", {guestSharingEnabled:false});
  expect((await post("/guest/thread", {}, token)).status).toBe(401);
  await expect(share()).rejects.toThrow("Labs");
  await local("preferences", "device", {guestSharingEnabled:true});
  expect((await guests({type:"list"})).links).toEqual([]);
  expect((await post("/guest/thread", {}, token)).status).toBe(401);
});

test("a guest reads one conversation and nothing else of it", async () => {
  const { secret, url } = await share();
  expect(await (await fetch(url)).text()).toContain("Guest");
  const token = await join_(secret);
  const { version, expires, ...seen } = await view(token);
  expect(seen).toEqual({
    title: "Thread shared",
    running: false,
    mayAsk: false,
    mayAttach: false,
    asked: [],
    messages: [
      { role: "user", text: "shared words" },
      { role: "assistant", text: "Answer to shared words", progress: [{ text: "Looking" }], steps: 1 },
      { role: "error", text: "" },
    ],
  });
  expect(expires).toBe(clock + day);
  expect(await (await post("/guest/thread", { seen: version }, token)).json()).toEqual({ version });
});

test("a running turn shows up without its tools or its session", async () => {
  const token = await join_((await share()).secret);
  const body = {
    id: "shared",
    workspace: root,
    provider: "claude",
    prompt: "Go",
    access: "full-access",
  };
  const running: Response = await local("run", { ...body, turnId: "live", userText: "Go" });
  await running.body!.getReader().read();
  clock += 1000;
  const seen = await view(token);
  expect(seen.running).toBe(true);
  expect(seen.messages.at(-1)).toMatchObject({ role: "assistant", text: "Half an answer" });
  expect(JSON.stringify(seen)).not.toMatch(/private|session|Bash/);
});

test("a link opens in one browser, once", async () => {
  const { secret } = await share();
  const answers = await Promise.all([1, 2, 3].map(() => post("/guest/join", { secret })));
  expect(answers.map((it) => it.status).sort()).toEqual([200, 401, 401]);
  expect((await guests({ type: "list" })).links[0].joined).toBe(true);
  // The secret in the link is no session, before or after.
  expect((await post("/guest/thread", {}, secret)).status).toBe(401);
  const unopened = await share({ thread: "other" });
  expect((await post("/guest/thread", {}, unopened.secret)).status).toBe(401);
});

test("a link ends when it expires, is stopped or replaced, and when its thread goes", async () => {
  const refused = async (token: string) =>
    expect((await post("/guest/thread", {}, token)).status).toBe(401);
  const expired = await share({ hours: 1 });
  clock += 3600_000;
  expect((await post("/guest/join", { secret: expired.secret })).status).toBe(401);
  let token = await join_((await share({ hours: 1 })).secret);
  clock += 3600_000;
  await refused(token);
  expect((await guests({ type: "list" })).links).toEqual([]);

  const stopped = await share({ messages: true });
  token = await join_(stopped.secret);
  await view(token);
  await guests({ type: "stop", id: stopped.link.id });
  await refused(token);
  expect((await post("/guest/message", { text: "hi" }, token)).status).toBe(401);

  token = await join_((await share()).secret);
  await share();
  await refused(token);

  token = await join_((await share()).secret);
  await save([{ ...thread("shared", "x"), archivedAt: 1 }]);
  await refused(token);
  expect((await guests({ type: "list" })).links).toEqual([]);
  await expect(share()).rejects.toThrow("archived");
  await expect(share({ thread: "gone" })).rejects.toThrow("not saved");
});

test("a link outlives a restart, and is not in the database in the clear", async () => {
  const { secret } = await share();
  const token = await join_(secret);
  await host.close();
  for (const name of ["state.sqlite", "state.sqlite-wal"]) {
    const file = Bun.file(join(folder, "profile", name));
    if (!(await file.exists())) continue;
    const bytes = Buffer.from(await file.bytes());
    expect(bytes.includes(secret) || bytes.includes(token)).toBe(false);
  }
  host = start();
  gateway = ((await local("access", { type: "snapshot" })) as AccessReply).endpoints[0].url;
  expect((await view(token)).title).toBe("Thread shared");
});

test("a guest's session opens nothing a device's does", async () => {
  const token = await join_((await share({ messages: true })).secret);
  const methods = `init sync persist access guests machines moveThread receiveThread offerThread connect
    preferences addProject browseFolders projects saveMcpServer forgetThread respond steer cancel
    read save list git gitAction diff worktrees run follow models usage saveSecret`.split(/\s+/);
  for (const method of methods)
    expect([method, (await post("/api/" + method, [root, "x"], token)).status]).toEqual([method, 401]);
  for (const path of [
    "/session",
    "/sign-out",
    "/control/window",
    "/guest/../api/init",
    "/guest/%2e%2e/api/init",
  ])
    expect((await post(path, [], token)).status).toBe(401);
  for (const path of [
    "/guest/",
    "/guest/run",
    "/guest/api/init",
    "/guest/thread/other",
    "/guest//thread",
  ])
    expect((await post(path, { thread: "other" }, token)).status).toBe(404);
  // Asking for another thread by name does not change which one it is.
  const other = await post("/guest/thread", { thread: "other", id: "other" }, token);
  expect((await other.json()).title).toBe("Thread shared");
  for (const path of ["/api/terminal", "/api/live?page=x"]) {
    const ws = new WebSocket(gateway.replace("http", "ws") + path, ["w-code", token]);
    const opened = await new Promise((resolve) => {
      ws.onopen = () => resolve(true);
      ws.onclose = () => resolve(false);
    });
    expect(opened).toBe(false);
  }
  // Nor the other way round, and the window's token opens neither.
  const { code } = (await local("access", { type: "code" })) as AccessReply;
  const device: PairReply = await (await post("/pair", { code: code!.code })).json();
  for (const wrong of [device.token, new URL(host.url).hash.slice(1), "", "x".repeat(5000)])
    expect((await post("/guest/thread", {}, wrong)).status).toBe(401);
  // A device cannot share threads either.
  const list = await post("/api/guests", [{ type: "list" }], device.token);
  expect(await list.text()).toContain("Only W Code on that computer");
});

test("a guest's message waits, runs nothing and cannot hide text", async () => {
  const reading = await join_((await share({ thread: "other" })).secret);
  expect((await post("/guest/message", { text: "Run this" }, reading)).status).toBe(403);
  const { link, secret } = await share({ messages: true });
  const token = await join_(secret);
  const ask = (text: unknown) => post("/guest/message", { text }, token);
  const hidden = "\u{e0072}\u{e006d}\u200b\u202e\u0007";
  expect((await ask(`Please${hidden} add tests\r\nThanks 👩‍💻`)).status).toBe(200);
  for (const bad of ["", " \n", hidden, 7, null, ["x"], "x".repeat(4001)])
    expect((await ask(bad)).status).toBe(403);
  expect((await post("/guest/message", "x".repeat(200_000), token)).status).toBe(403);
  const [waiting] = (await guests({ type: "list" })).links.filter(({ id }) => id === link.id);
  expect(waiting.proposed.map((item) => item.text)).toEqual(["Please add tests\nThanks 👩‍💻"]);
  expect((await view(token)).asked).toHaveLength(1);
  const more = await Promise.all(["2", "3", "4", "5"].map(ask));
  expect(more.map((it) => it.status).sort()).toEqual([200, 200, 429, 429]);
  expect(prompts).toEqual([]);
  expect(((await local("init")) as Info).state.threads.find((it) => it.id === "shared")!.draft).toBe(
    "unsent draft",
  );
  await guests({ type: "answer", id: link.id, message: waiting.proposed[0].id });
  expect((await view(token)).asked).toHaveLength(2);
});

test("files wait on the host until the owner answers, and never outlive the link", async () => {
  const stored = () => {
    try {
      return readdirSync(join(folder, "profile/guest-files"));
    } catch {
      return [];
    }
  };
  const send = (token: string, text: string, files: [name: string, size: number][]) => {
    const form = new FormData();
    form.set("text", text);
    for (const [name, size] of files) form.append("file", new File(["x".repeat(size)], name));
    return fetch(gateway + "/guest/message", {
      method: "POST",
      headers: { authorization: "Bearer " + token },
      body: form,
    });
  };
  const without = await join_((await share({ thread: "other", messages: true })).secret);
  expect((await send(without, "Look", [["a.txt", 1]])).status).toBe(403);
  // Files need messages to come along with.
  expect((await share({ thread: "other", files: true })).link.files).toBe(false);

  const { link, secret } = await share({ messages: true, files: true });
  const token = await join_(secret);
  expect(await view(token)).toMatchObject({ mayAsk: true, mayAttach: true });
  expect((await send("wrong", "Look", [["a.txt", 1]])).status).toBe(401);
  const MB = 1024 * 1024;
  const five: [string, number][] = Array.from({ length: 5 }, (_, i) => [i + ".txt", 1]);
  expect((await send(token, "Look", five)).status).toBe(403);
  expect((await send(token, "Look", [["big.bin", 10 * MB + 1]])).status).toBe(403);
  expect((await send(token, "Look", [["huge.bin", 12 * MB]])).status).toBe(403);
  expect((await send(token, "", [])).status).toBe(403);
  expect(stored()).toEqual([]);

  const names: [string, number][] = [
    ["../../profile/state.sqlite", 3],
    ["photo\u202egnp.exe", 4],
  ];
  expect((await send(token, "", names)).status).toBe(200);
  const proposed = async () =>
    (await guests({ type: "list" })).links.find(({ id }) => id === link.id)!.proposed;
  const [{ files }] = await proposed();
  expect(files).toMatchObject([
    { name: "state.sqlite", size: 3 },
    { name: "photognp.exe", size: 4 },
  ]);
  expect(stored().sort()).toEqual(files!.map(({ id }) => id).sort());
  expect((await view(token)).asked).toEqual([{ text: "", files: ["state.sqlite", "photognp.exe"] }]);
  const read = (id: string) =>
    fetch(host.origin + "/api/guestFile", {
      method: "POST",
      headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
      body: JSON.stringify([id]),
    });
  expect(await (await read(files![0].id)).text()).toBe("xxx");
  for (const id of ["../state.sqlite", "", crypto.randomUUID()]) expect((await read(id)).ok).toBe(false);
  // Not even the one who sent it gets it back, and no device does.
  expect((await post("/api/guestFile", [files![0].id], token)).status).toBe(401);
  const { code } = (await local("access", { type: "code" })) as AccessReply;
  const device: PairReply = await (await post("/pair", { code: code!.code })).json();
  expect((await post("/api/guestFile", [files![0].id], device.token)).ok).toBe(false);

  expect((await send(token, "Two", [["two.bin", 9 * MB]])).status).toBe(200);
  expect((await send(token, "Three", [["three.bin", 10 * MB]])).status).toBe(200);
  expect((await send(token, "Four", [["four.bin", 1]])).status).toBe(429);
  await guests({ type: "answer", id: link.id, message: (await proposed())[0].id });
  expect(stored()).toHaveLength(2);
  expect((await send(token, "Too much together", [["five.bin", 2 * MB]])).status).toBe(429);
  expect(stored()).toHaveLength(2);
  expect(prompts).toEqual([]);

  // What nothing names any more goes at the next start, and what waits stays.
  await Bun.write(join(folder, "profile/guest-files/left-over"), "x");
  await host.close();
  host = start();
  gateway = ((await local("access", { type: "snapshot" })) as AccessReply).endpoints[0].url;
  expect(stored()).toHaveLength(2);
  await guests({ type: "stop", id: link.id });
  expect(stored()).toEqual([]);
}, 20_000);

test("guessing is cut off, and other origins and names are refused", async () => {
  const { secret } = await share();
  const evil = { origin: "http://evil.example" };
  expect((await post("/guest/join", { secret }, undefined, evil)).status).toBe(403);
  expect((await post("/guest/join", { secret }, undefined, { host: "evil.example" })).status).toBe(403);
  for (let i = 0; i < 10; i++) expect((await post("/guest/join", { secret: "x" + i })).status).toBe(401);
  expect((await post("/guest/join", { secret })).status).toBe(429);
  clock += 61_000;
  const token = await join_(secret);
  expect((await post("/guest/thread", {}, token, evil)).status).toBe(403);
});

test("nothing can be shared while no address reaches this computer, or for longer than a week", async () => {
  await expect(share({ hours: 24 * 8 })).rejects.toThrow("seven days");
  await expect(share({ hours: Number.NaN })).rejects.toThrow("seven days");
  const { secret } = await share();
  await local("access", { type: "network", mode: "off" });
  await expect(post("/guest/join", { secret })).rejects.toThrow();
  await expect(share()).rejects.toThrow("Turn on network access");
});
