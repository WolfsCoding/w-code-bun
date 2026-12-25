import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import type { Info, Thread } from "@w-code/contracts";
import { alertText, expoPush, type Push } from "./alerts";
import type { AccessAction, AccessReply, PairReply } from "./types";

const prompt = "Rotate the key in secrets/prod.env";
const token = (name: string) => `ExponentPushToken[${name.padEnd(22, "0")}]`;
let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
let root: string;
let clock = Date.now();
let sent: Push[] = [];
let gone = new Set<string>();
/** Settles with the next alert that is handed over. */
let next = Promise.withResolvers<void>();
beforeEach(async () => {
  project = await fixture();
  root = realpathSync.native(project.root);
  clock = Date.now();
  sent = [];
  gone = new Set();
  next = Promise.withResolvers();
  host = startHost({
    ...project,
    assets: resolve(import.meta.dir, "../../../examples/frontend"),
    remote: {
      profile: project.profile,
      now: () => clock,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => {
        throw Error("not found");
      },
      async push(pushes) {
        sent.push(...pushes);
        next.resolve();
        next = Promise.withResolvers();
        return pushes.map(({ to }) => ({ gone: gone.has(to) }));
      },
    },
    run: async (input, emit) => {
      emit({ type: "text", value: "The new key is hunter2" });
      if (input.prompt === "ask")
        await input.ask!({ id: "1", name: "Command", detail: "cat secrets/prod.env" });
      if (input.prompt === "fail") throw Error("secrets/prod.env is missing");
      if (input.prompt === "wait")
        await new Promise<void>((done) => input.signal.addEventListener("abort", () => done()));
    },
  });
});
afterEach(async () => {
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
});
async function local(method: string, ...args: unknown[]) {
  const response = await fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw Error(await response.text());
  return response.json();
}
const access = (action: AccessAction): Promise<AccessReply> => local("access", action);
async function phone(name: string) {
  const gateway = (await access({ type: "network", mode: "lan" })).endpoints[0].url;
  const { code } = (await access({ type: "code" })).code!;
  const reply = await fetch(gateway + "/pair", {
    method: "POST",
    body: JSON.stringify({ code, name, kind: "app" }),
  });
  const session = (await reply.json()) as PairReply;
  const post = (path: string, body: unknown = [], headers = {}) =>
    fetch(gateway + path, {
      method: "POST",
      headers: { authorization: "Bearer " + session.token, ...headers },
      body: JSON.stringify(body),
    });
  return { ...session, post, alerts: (action: unknown) => post("/api/phoneAlerts", [action]) };
}
/** Runs one turn to its end, from the computer's own window. */
async function turn(prompt: string, id: string = crypto.randomUUID()) {
  const response = await fetch(host.origin + "/api/run", {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify({
      id,
      workspace: root,
      project: root,
      provider: "claude",
      access: "auto",
      prompt,
      model: "",
      userText: prompt,
    }),
  });
  if (!response.ok) throw Error(await response.text());
  return { id, ended: response.text() };
}

test("no alert leaves the computer until the user turns them on, and only for phones that asked", async () => {
  const a = await phone("A");
  await phone("B");
  expect(await (await a.alerts({ type: "on", token: token("a") })).json()).toEqual({ mode: "off" });
  await (
    await turn("hello")
  ).ended;
  expect(sent).toEqual([]);
  await access({ type: "alerts", mode: "private" });
  const arrived = next.promise;
  const { id } = await turn("hello");
  await arrived;
  expect(sent).toEqual([
    {
      to: token("a"),
      title: "W Code",
      body: "An agent finished.",
      data: { host: a.host.id, thread: id },
    },
  ]);
  await a.alerts({ type: "off" });
  await (
    await turn("hello")
  ).ended;
  expect(sent).toHaveLength(1);
});

test("an alert says nothing about the work, and with names on only the title and the project", async () => {
  const a = await phone("A");
  await a.alerts({ type: "on", token: token("a") });
  await access({ type: "alerts", mode: "private" });
  const info = (await local("init")) as Info;
  const thread = { ...info.state.threads[0], id: "t", title: "Rotate keys", messages: [] } as Thread;
  await local("persist", { ...info.state, threads: [thread, ...info.state.threads] }, [root]);

  let arrived = next.promise;
  const asking = await turn("ask", "t");
  await arrived;
  arrived = next.promise;
  expect(await local("respond", "t", "1", { allow: true })).toBeTrue();
  await asking.ended;
  await arrived;
  arrived = next.promise;
  await turn("fail", "t");
  await arrived;
  arrived = next.promise;
  await turn(prompt, "t");
  await arrived;
  expect(sent.map(({ title, body }) => [title, body])).toEqual([
    ["W Code", "An agent needs your answer."],
    ["W Code", "An agent finished."],
    ["W Code", "An agent stopped with an error."],
    ["W Code", "An agent finished."],
  ]);
  const text = JSON.stringify(sent);
  for (const secret of ["prod.env", "hunter2", "Rotate", "orbit", a.token, a.device.id, project.profile])
    expect(text).not.toContain(secret);

  sent = [];
  await access({ type: "alerts", mode: "named" });
  arrived = next.promise;
  await turn("fail", "t");
  await arrived;
  expect(sent[0]).toMatchObject({ title: "Rotate keys", body: "Stopped with an error in orbit" });
  expect(JSON.stringify(sent)).not.toContain("prod.env");
});

test("a phone gets no alert from the moment its access ends, however it ends", async () => {
  await access({ type: "alerts", mode: "private" });
  const [lost, left, idle, kept] = [
    await phone("1"),
    await phone("2"),
    await phone("3"),
    await phone("4"),
  ];
  for (const [i, it] of [lost, left, idle, kept].entries())
    await it.alerts({ type: "on", token: token("phone" + i) });
  // Revoked while a turn runs that would alert it.
  let arrived = next.promise;
  const asking = await turn("ask", "t");
  await arrived;
  expect(sent).toHaveLength(4);
  await access({ type: "revoke", id: lost.device.id });
  await left.post("/sign-out");
  sent = [];
  arrived = next.promise;
  await local("respond", "t", "1", { allow: true });
  await asking.ended;
  await arrived;
  expect(sent.map((push) => push.to).sort()).toEqual([token("phone2"), token("phone3")]);
  expect((await lost.alerts({ type: "on", token: token("phone0") })).status).toBe(401);
  clock += 20 * 24 * 3600_000;
  await kept.post("/session");
  clock += 15 * 24 * 3600_000;
  sent = [];
  arrived = next.promise;
  await turn("hello");
  await arrived;
  expect(sent.map((push) => push.to)).toEqual([token("phone3")]);
});

test("a stopped turn is no news, and a phone that removed the app is forgotten", async () => {
  const a = await phone("A");
  await access({ type: "alerts", mode: "private" });
  await a.alerts({ type: "on", token: token("a") });
  const stopped = await turn("wait", "t");
  await local("cancel", "t");
  await stopped.ended;
  expect(sent).toEqual([]);
  gone.add(token("a"));
  const arrived = next.promise;
  await turn("hello");
  await arrived;
  await (
    await turn("hello")
  ).ended;
  expect(sent).toHaveLength(1);
});

test("one phone that pairs again gets each alert once", async () => {
  await access({ type: "alerts", mode: "private" });
  const before = await phone("A");
  await before.alerts({ type: "on", token: token("a") });
  const after = await phone("A again");
  await after.alerts({ type: "on", token: token("a") });
  const arrived = next.promise;
  await turn("hello");
  await arrived;
  expect(sent).toHaveLength(1);
});

test("only a paired phone registers, with a push address and nothing else", async () => {
  await expect(local("phoneAlerts", { type: "on", token: token("a") })).rejects.toThrow(
    "Only a paired phone",
  );
  const a = await phone("A");
  for (const bad of ["", "https://evil.example", token("a") + "\n", { a: 1 }, null])
    expect((await a.alerts({ type: "on", token: bad })).status).toBe(400);
  // Whether alerts are sent, and what they say, is decided at the computer.
  expect((await a.post("/api/access", [{ type: "alerts", mode: "named" }])).status).toBe(400);
  await expect(access({ type: "alerts", mode: "everything" as never })).rejects.toThrow(
    "Unknown alerts",
  );
  expect((await access({ type: "snapshot" })).alerts).toBe("off");
});

test("Expo's service gets the text and the ids, and says which apps are gone", async () => {
  let asked: { url: string; body: Record<string, unknown>[]; headers: Headers } | undefined;
  const send = expoPush(async (url, init) => {
    asked = { url, body: JSON.parse(String(init.body)), headers: new Headers(init.headers) };
    return Response.json({
      data: [
        { status: "ok", id: "1" },
        { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } },
      ],
    });
  });
  const push = {
    ...alertText("private", "asks", { title: "Secret" }),
    data: { host: "h", thread: "t" },
  };
  const results = await send([
    { to: token("a"), ...push },
    { to: token("b"), ...push },
  ]);
  expect(results).toEqual([{ gone: false }, { gone: true }]);
  expect(asked!.url).toBe("https://exp.host/--/api/v2/push/send");
  expect(asked!.headers.has("authorization")).toBeFalse();
  expect(asked!.body[0]).toEqual({
    to: token("a"),
    title: "W Code",
    body: "An agent needs your answer.",
    data: { host: "h", thread: "t" },
    sound: "default",
    priority: "high",
    channelId: "agents",
    ttl: 86400,
  });
  const down = expoPush(async () => new Response("no", { status: 503 }));
  await expect(down([{ to: token("a"), ...push }])).rejects.toThrow("503");
});
