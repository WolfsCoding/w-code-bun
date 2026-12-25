import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { scriptedAgent } from "@w-code/testing/agentFixture";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import { connectServer } from "@w-code/mcp/client";
import { startSignIn } from "@w-code/mcp/oauth";
import type { Policy } from "@w-code/policy";
import type { AccessAction, AccessReply, OutsideAction, OutsideReply, PairReply } from "./types";

let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
let agent: ReturnType<typeof scriptedAgent>;
let clock: number;
const closing: (() => void)[] = [];

const start = (policy?: Policy) =>
  startHost({
    ...project,
    policy,
    assets: resolve(import.meta.dir, "../../../examples/frontend"),
    run: agent.run,
    remote: {
      profile: project.profile,
      now: () => clock,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
    },
  });
beforeEach(async () => {
  project = await fixture();
  agent = scriptedAgent();
  clock = Date.now();
  host = start();
});
afterEach(async () => {
  for (const close of closing.splice(0)) close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function api<T>(name: string, ...args: unknown[]): Promise<T> {
  const response = await fetch(host.origin + "/api/" + name, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw Error(await response.text());
  return response.json() as Promise<T>;
}
const act = (action: OutsideAction) => api<OutsideReply>("outsideAgents", action);
const turnOn = async () => (await act({ type: "turn", on: true })).url!;
/** The page the user's browser shows, and what it does next. */
async function browse(address: string) {
  const text = await (await fetch(address)).text();
  const next = /url=(\/oauth\/wait\?id=[\w-]+)/.exec(text)?.[1];
  return { text, next: next && new URL(next, address).href };
}
/** Signs in as an MCP client does, with the user allowing it. */
async function signIn(url: string, access: "read-only" | "auto" | "full-access") {
  const flow = await startSignIn(url);
  const { text, next } = await browse(flow.url);
  const [request] = (await act({ type: "list" })).requests;
  expect(text).toContain(`<output>${request.code}</output>`);
  const waiting = fetch(next!);
  await act({ type: "allow", id: request.id, access });
  expect(await (await waiting).text()).toContain("You are signed in");
  return (await flow.done).access;
}
async function connect(url: string, token: string) {
  const headers = [{ name: "Authorization", value: "Bearer " + token, sensitive: true }];
  const signal = AbortSignal.timeout(20_000);
  const { request, close } = await connectServer(
    { name: "wcode", transport: { type: "http", url, headers } },
    ".",
    signal,
  );
  closing.push(close);
  return {
    names: async () =>
      ((await request("tools/list", {}, signal)).tools as { name: string }[]).map((x) => x.name),
    async call(name: string, args: object = {}) {
      const result = await request("tools/call", { name, arguments: args }, signal);
      const { text } = (result.content as { text: string }[])[0];
      if (result.isError) throw Error(text);
      return JSON.parse(text);
    },
  };
}

test("nobody gets in until the user turns it on and allows the sign-in", async () => {
  expect(await act({ type: "list" })).toEqual({ agents: [], requests: [] });
  const url = await turnOn();
  const challenge = await fetch(url, { method: "POST", body: "{}" });
  expect(challenge.status).toBe(401);
  expect(challenge.headers.get("www-authenticate")).toContain("oauth-protected-resource/mcp");

  const token = await signIn(url, "read-only");
  const { agents, requests } = await act({ type: "list" });
  expect(requests).toEqual([]);
  expect(agents).toMatchObject([{ name: "W Code Bun", access: "read-only" }]);
  const client = await connect(url, token);
  expect(await client.names()).toEqual([
    ...["list_projects", "list_threads", "read_thread", "wait_for_thread", "list_models"],
  ]);
  const [{ id, folder }] = await client.call("list_projects");
  expect(folder).toBe(await realpath(project.root));
  const { threads } = await client.call("list_threads", { project: join(folder, "src") });
  expect(threads[0]).toMatchObject({ project: id, status: "idle" });
  expect((await client.call("read_thread", { thread: threads[0].id })).messages.length).toBeGreaterThan(
    0,
  );
  // The list leaves the tool out, and a call to it anyway is refused.
  await expect(client.call("start_thread", { project: id, prompt: "SAY Hi" })).rejects.toThrow(
    "no tool",
  );

  await act({ type: "turn", on: false });
  await expect(fetch(url, { method: "POST" })).rejects.toThrow();
  expect(await turnOn()).toBe(url);
  await client.call("list_projects");
  await act({ type: "revoke", id: agents[0].id });
  await expect(client.call("list_projects")).rejects.toThrow("401");
});

test("an agent starts, answers, waits for and stops threads, up to the mode it was given", async () => {
  const url = await turnOn();
  const client = await connect(url, await signIn(url, "auto"));
  const [{ folder }] = await client.call("list_projects");
  const { thread } = await client.call("start_thread", {
    project: folder,
    prompt: "SAY Three.",
    title: "Count",
  });
  expect(await client.call("wait_for_thread", { thread })).toMatchObject({
    ...{ thread, status: "completed", reply: "Three.\n" },
  });
  // The user's default is Full access, and the agent has less.
  expect(agent.inputs.at(-1)!.access).toBe("auto");
  await expect(
    client.call("start_thread", { project: folder, prompt: "SAY Hi", access: "full-access" }),
  ).rejects.toThrow("With auto access");

  await client.call("send_message", { thread, message: "HOLD it" });
  const waiting = client.call("wait_for_thread", { thread, minutes: 5 });
  expect(await client.call("stop_thread", { thread })).toEqual({ thread, stopped: true });
  expect(await waiting).toMatchObject({ status: "stopped" });

  const strong = await connect(url, await signIn(url, "full-access"));
  const free = await strong.call("start_thread", { project: folder, prompt: "SAY Free" });
  await strong.call("wait_for_thread", { thread: free.thread });
  await expect(client.call("send_message", { thread: free.thread, message: "SAY x" })).rejects.toThrow(
    "do more",
  );
  await expect(client.call("stop_thread", { thread: free.thread })).rejects.toThrow("do more");

  // Taking the access away also ends what the agent waits for.
  await client.call("send_message", { thread, message: "HOLD again" });
  const left = client.call("wait_for_thread", { thread, minutes: 5 });
  left.catch(() => {});
  const { agents } = await act({ type: "list" });
  await act({ type: "revoke", id: agents.find((item) => item.access === "auto")!.id });
  await expect(left).rejects.toThrow();
  // What it started goes on without it.
  agent.release("again");
  expect(await strong.call("wait_for_thread", { thread })).toMatchObject({ status: "completed" });
});

test("a sign-in ends after 30 days, and the user can say no", async () => {
  const url = await turnOn();
  const token = await signIn(url, "read-only");
  await (await connect(url, token)).call("list_projects");
  clock += 30 * 24 * 3600_000;
  await expect(connect(url, token)).rejects.toThrow("401");
  expect((await act({ type: "list" })).agents).toEqual([]);

  const flow = await startSignIn(url);
  const { next } = await browse(flow.url);
  const [{ id }] = (await act({ type: "list" })).requests;
  await act({ type: "deny", id });
  await fetch(next!);
  await expect(flow.done).rejects.toThrow("declined");
  await expect(act({ type: "allow", id, access: "auto" })).rejects.toThrow("over");

  const late = await startSignIn(url);
  const page = await browse(late.url);
  clock += 11 * 60_000;
  expect((await browse(page.next!)).text).toContain("Nobody answered in time");
  late.cancel();
});

test("only a program on this computer, with its own code, gets a token", async () => {
  const url = await turnOn();
  const origin = new URL(url).origin;
  const register = (redirect: string, headers = {}) =>
    fetch(origin + "/oauth/register", {
      method: "POST",
      headers,
      body: JSON.stringify({ client_name: "Mine", redirect_uris: [redirect] }),
    });
  const here = "http://localhost:4000/callback";
  for (const other of [
    "https://evil.example/",
    "http://evil.example/",
    "http://localhost:1/#x",
    "javascript:1",
  ])
    expect((await register(other)).status).toBe(400);
  // A web page, and a name that was pointed at this computer.
  expect((await register(here, { origin: "https://evil.example" })).status).toBe(403);
  expect((await register(here, { host: "evil.example" })).status).toBe(403);
  // Tailscale and the local network reach the gateway with other names.
  expect((await register(here, { host: "192.168.0.2:4780" })).status).toBe(401);

  const { client_id } = await (await register(here)).json();
  const verifier = "v".repeat(43);
  const link = (change: Record<string, string> = {}) =>
    origin +
    "/oauth/authorize?" +
    new URLSearchParams({
      ...{ response_type: "code", client_id, redirect_uri: "http://localhost:5000/callback" },
      ...{ code_challenge: createHash("sha256").update(verifier).digest("base64url") },
      ...{ code_challenge_method: "S256", state: "s", ...change },
    });
  const [body, signature] = client_id.split(".");
  const forged = Buffer.from(JSON.stringify({ name: "Mine", redirects: [here, "http://localhost/x"] }));
  const wrong: Record<string, string>[] = [
    { client_id: body + "." + "A".repeat(signature.length) },
    { client_id: forged.toString("base64url") + "." + signature },
    { redirect_uri: "http://localhost:5000/elsewhere" },
    { redirect_uri: "https://evil.example/callback" },
  ];
  for (const change of wrong) {
    const response = await fetch(link(change), { redirect: "manual" });
    expect([response.status, response.headers.get("location")]).toEqual([400, null]);
  }
  const plain = await fetch(link({ code_challenge_method: "plain" }), { redirect: "manual" });
  expect(plain.headers.get("location")).toContain("error=invalid_request");
  expect((await act({ type: "list" })).requests).toEqual([]);

  async function code() {
    const { next } = await browse(link());
    const [{ id }] = (await act({ type: "list" })).requests;
    await act({ type: "allow", id, access: "read-only" });
    const { headers } = await fetch(next!, { redirect: "manual" });
    const target = new URL(headers.get("location")!);
    expect([target.origin, target.searchParams.get("state")]).toEqual(["http://localhost:5000", "s"]);
    // The answer is there once.
    expect((await browse(next!)).text).toContain("used already");
    return target.searchParams.get("code")!;
  }
  const swap = (code: string, change: Record<string, string> = {}) =>
    fetch(origin + "/oauth/token", {
      method: "POST",
      body: new URLSearchParams({
        ...{ grant_type: "authorization_code", client_id, code, code_verifier: verifier },
        ...{ redirect_uri: "http://localhost:5000/callback", ...change },
      }),
    }).then((response) => response.status);
  const first = await code();
  expect(await swap(first, { code_verifier: "w".repeat(43) })).toBe(400);
  // A wrong try spent it.
  expect(await swap(first)).toBe(400);
  expect(await swap(await code(), { resource: "http://127.0.0.1:1/mcp" })).toBe(400);
  const late = await code();
  clock += 61_000;
  expect(await swap(late)).toBe(400);
  const good = await code();
  expect(await swap(good)).toBe(200);
  expect(await swap(good)).toBe(400);
});

test("an administrator who turns connections off ends it for agents that were in", async () => {
  await signIn(await turnOn(), "read-only");
  await host.close();
  host = start({ organization: "Orbit", settings: {}, limits: { connect: false } });
  expect((await act({ type: "list" })).url).toBeUndefined();
  await expect(act({ type: "turn", on: true })).rejects.toThrow("Orbit does not allow connections");
});

test("a paired device cannot let agents in", async () => {
  const access = (action: AccessAction) => api<AccessReply>("access", action);
  const { endpoints } = await access({ type: "network", mode: "lan" });
  const gateway = endpoints[0].url;
  const { code } = await access({ type: "code" });
  const pair = await fetch(gateway + "/pair", {
    method: "POST",
    body: JSON.stringify({ code: code!.code, name: "Phone", kind: "app" }),
  });
  const { token } = (await pair.json()) as PairReply;
  const response = await fetch(gateway + "/api/outsideAgents", {
    method: "POST",
    headers: { authorization: "Bearer " + token },
    body: JSON.stringify([{ type: "turn", on: true }]),
  });
  expect(await response.text()).toContain("Only W Code on that computer");
});
