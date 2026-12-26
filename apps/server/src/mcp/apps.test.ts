import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ServersForTurn } from "@w-code/agents/mcp";
import type { ReadyServer } from "@w-code/mcp";
import { mcpApps } from "./apps";
import { frameStore } from "../pages/frames";

const TOKEN = "probe-secret-value";
const origin = "http://127.0.0.1:4000";
const folder = await mkdtemp(join(tmpdir(), "wcb-apps-"));
const log = join(folder, "log");
const root = import.meta.dir;
const file = resolve(import.meta.dir, "../../../../packages/mcp/src/fixtures/app-server.ts");
const place = { thread: "one", project: "p", root };
const never = new AbortController().signal;

const stdio = (name = "probe", args = [file]): ReadyServer => ({
  name,
  transport: {
    type: "stdio",
    command: process.execPath,
    args,
    env: [
      { name: "PROBE_TOKEN", value: TOKEN, sensitive: true },
      { name: "PROBE_LOG", value: log, sensitive: false },
    ],
  },
});
const setup = (...servers: ReadyServer[]): ServersForTurn => ({ servers, report: () => {} });
let current: ServersForTurn | undefined = setup(stdio());
const frames = frameStore(new Database(":memory:"));
const apps = mcpApps(frames, async () => current);
const call = (tool = "chart", server = "probe") => ({
  ...{ step: "1", server, tool, input: { a: 1 } },
  result: { content: [{ type: "text", text: "sent " + TOKEN }] },
});
// Bun waits for `rejects` without letting the server answer.
const failure = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: Error) => error.message,
  );
const open = async () => (await apps.find(call(), setup(stdio()), place, never))!.id;

afterAll(async () => {
  await apps.close();
  await rm(folder, { recursive: true, force: true });
});

test("keeps the app of a tool with the call, and without secrets", async () => {
  const link = await apps.find(call(), setup(stdio()), place, never);
  expect(link).toEqual({ id: expect.any(String), server: "probe", title: "Chart" });
  expect(await apps.openApp(link!.id)).toEqual({
    input: { a: 1 },
    result: { content: [{ type: "text", text: "sent ••••" }] },
    border: true,
  });
  const response = frames.serve(link!.id, origin);
  expect(await response.text()).toContain("<p>Chart ••••</p>");
  const policy = response.headers.get("content-security-policy")!;
  expect(policy).toStartWith("sandbox allow-scripts allow-forms; default-src 'none';");
  expect(policy).toContain("connect-src https://api.example.com;");
  expect(policy).toContain("script-src 'unsafe-inline' https://cdn.example.com;");
  expect(policy).not.toMatch(/'self'|https:[ ;]/);
});

test("finds nothing for other tools and servers", async () => {
  const mcp = setup(stdio());
  expect(await apps.find(call("save"), mcp, place, never)).toBe(undefined);
  expect(await apps.find(call("gone"), mcp, place, never)).toBe(undefined);
  expect(await apps.find(call("chart", "other"), mcp, place, never)).toBe(undefined);
  expect(await failure(apps.find(call(), mcp, place, AbortSignal.abort()))).toContain("aborted");
  expect(await failure(apps.find(call(), setup(stdio("probe", ["gone.ts"])), place, never))).toContain(
    "The server stopped.",
  );
});

test("an app calls the tools its server offers it, and asks first unless they only read", async () => {
  const id = await open();
  const answer = await apps.callAppTool(id, "count", { b: 2 }, false);
  expect(JSON.stringify(answer)).toMatch(/count \{\\"b\\":2\} \d+ ••••/);
  const saves = async () => (await Bun.file(log).text()).split("tools/call save").length - 1;
  expect(await apps.callAppTool(id, "save", {}, false)).toEqual({ ask: "Save notes" });
  expect(await saves()).toBe(0);
  expect(await apps.callAppTool(id, "save", {}, true)).toHaveProperty("result");
  expect(await saves()).toBe(1);
  for (const name of ["private", "gone"])
    expect(await failure(apps.callAppTool(id, name, {}, true))).toContain("cannot call that tool");
  expect(await apps.readAppResource(id, "ui://probe/chart")).toHaveProperty("contents");
  expect(await failure(apps.readAppResource(id, "file:///etc"))).toContain("No file:///etc for ••••");
  expect(await failure(apps.callAppTool("gone", "count", {}, true))).toContain("no longer exists");
});

test("starts a server again after it stopped", async () => {
  const id = await open();
  expect(await failure(apps.callAppTool(id, "stop", {}, false))).toContain("The server stopped.");
  await apps.callAppTool(id, "stop", {}, false).catch(() => {});
  expect(await apps.callAppTool(id, "count", {}, false)).toMatchObject({
    result: { structuredContent: { calls: 1 } },
  });
});

test("an app loses its server when that is removed or becomes another one", async () => {
  const id = await open();
  for (const next of [undefined, setup(stdio("other")), setup(stdio("probe", [file, "x"]))]) {
    current = next;
    expect(await failure(apps.callAppTool(id, "count", {}, false))).toContain("not set up as it was");
  }
  current = setup(stdio());
});

test("talks to a server over HTTP, with its session and either kind of answer", async () => {
  const seen: (string | null)[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method === "DELETE") return new Response();
      if (request.headers.get("authorization") !== "Bearer " + TOKEN)
        return new Response(null, { status: 401 });
      const { id, method } = (await request.json()) as { id?: number; method: string };
      seen.push(`${method} ${request.headers.get("mcp-session-id")}`);
      if (id === undefined) return new Response(null, { status: 202 });
      const answer = (result: object) => ({ jsonrpc: "2.0", id, result });
      if (method === "initialize")
        return Response.json(answer({ protocolVersion: "2025-06-18" }), {
          headers: { "Mcp-Session-Id": "s1" },
        });
      if (method === "tools/list")
        return Response.json(
          answer({ tools: [{ name: "chart", _meta: { "ui/resourceUri": "ui://a" } }] }),
        );
      const contents = [{ uri: "ui://a", mimeType: "text/html; profile=mcp-app", text: "<p>Web" }];
      const ping = { jsonrpc: "2.0", method: "notifications/message", params: {} };
      return new Response(
        [ping, answer({ contents })]
          .map((data) => `event: message\r\ndata: ${JSON.stringify(data)}\r\n\r\n`)
          .join(""),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    },
  });
  const web = (value: string): ReadyServer => ({
    name: "web",
    transport: {
      type: "http",
      url: server.url.href,
      headers: [{ name: "Authorization", value, sensitive: true }],
    },
  });
  const link = await apps.find(call("chart", "web"), setup(web("Bearer " + TOKEN)), place, never);
  expect(await frames.serve(link!.id, origin).text()).toEndWith("<p>Web");
  expect(seen).toEqual([
    "initialize null",
    "notifications/initialized s1",
    "tools/list s1",
    "resources/read s1",
  ]);
  expect(
    await failure(apps.find(call("chart", "web"), setup(web("Bearer other")), place, never)),
  ).toContain("The server answered with 401.");
  await server.stop(true);
});

test("app lookups share a session, a cancelled read releases only its own reference", async () => {
  const reading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const deleted = Promise.withResolvers<void>();
  let opens = 0;
  let reads = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method === "DELETE") {
        deleted.resolve();
        return new Response(null, { status: 204 });
      }
      const { id, method } = (await request.json()) as { id?: number; method: string };
      if (id === undefined) return new Response(null, { status: 202 });
      if (method === "initialize") {
        opens++;
        return Response.json(
          { id, result: { protocolVersion: "2025-06-18" } },
          {
            headers: { "Mcp-Session-Id": "shared" },
          },
        );
      }
      if (method === "tools/list")
        return Response.json({
          id,
          result: { tools: [{ name: "chart", _meta: { "ui/resourceUri": "ui://a" } }] },
        });
      if (++reads === 2) reading.resolve();
      await release.promise;
      return Response.json({
        id,
        result: {
          contents: [{ uri: "ui://a", mimeType: "text/html;profile=mcp-app", text: "<p>Chart" }],
        },
      });
    },
  });
  const mcp = setup({ name: "probe", transport: { type: "http", url: server.url.href, headers: [] } });
  const pool = mcpApps(frames, async () => mcp);
  const stop = new AbortController();
  try {
    const first = failure(pool.find(call(), mcp, place, stop.signal));
    const other = pool.find(call(), mcp, place, never);
    await reading.promise;
    stop.abort();
    expect(await first).toContain("aborted");
    release.resolve();
    expect(await other).toMatchObject({ title: "chart" });
    expect(opens).toBe(1);
    await pool.close();
    await deleted.promise;
  } finally {
    release.resolve();
    await pool.close();
    await server.stop(true);
  }
});
