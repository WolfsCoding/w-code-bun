import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpReport, ReadyServer } from "@w-code/mcp";
import { repoPath } from "@w-code/testing/repo";
import { mcpRelay } from "./relay";

const probe = repoPath("packages/agents/src/fixtures/mcp-server.ts");
const origin = "http://127.0.0.1:4000";
const connected: McpReport[] = [{ name: "probe", state: "connected", tools: [] }];
let folder: string;
let now: number;
let relay: ReturnType<typeof mcpRelay>;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "wcb-relay-"));
  now = 0;
  relay = mcpRelay(() => now);
});
afterEach(async () => {
  await relay.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 3 });
});

const starts = () => {
  const log = join(folder, "starts");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0;
};
const server = (args = [probe]): ReadyServer => ({
  name: "probe",
  transport: {
    type: "stdio",
    command: process.execPath,
    args,
    env: [
      { name: "PROBE_TOKEN", value: "probe-secret-value", sensitive: true },
      { name: "PROBE_STARTS", value: join(folder, "starts"), sensitive: false },
    ],
  },
});
const join_ = (item = server(), provider: "claude" | "codex" = "claude") =>
  relay.join({ servers: [item], report: () => {} }, provider, folder, origin);
type Run = ReturnType<typeof join_>;
/** A run in which Claude starts the server itself, after which its tools are known. */
async function first(item = server()) {
  const run = join_(item);
  run.mcp.report(connected);
  await relay.learned();
  run.end();
}
async function call({ mcp }: Run, method: string, params = {}) {
  const { transport } = mcp.servers[0];
  if (transport.type !== "http") throw Error("Not relayed");
  const response = await relay.fetch(
    new Request(transport.url, {
      method: "POST",
      headers: transport.headers.map(({ name, value }): [string, string] => [name, value]),
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
    }),
  );
  if (!response.ok) return response.status;
  const text = await response.text();
  return JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text);
}

test("a server whose tools are known starts on its first call and ends with the run", async () => {
  await first();
  expect(starts()).toBe(1);
  const run = join_();
  expect((await call(run, "initialize")).result).toMatchObject({
    protocolVersion: "2025-06-18",
    capabilities: { tools: {} },
    serverInfo: { name: "probe" },
  });
  expect((await call(run, "server/discover")).error.code).toBe(-32601);
  const { tools } = (await call(run, "tools/list")).result;
  expect(tools.map((tool: { name: string }) => tool.name)).toEqual(["echo", "look"]);
  expect(starts()).toBe(1);
  const params = { name: "echo", arguments: { text: "hi" } };
  const hi = { id: 7, result: { content: [{ type: "text", text: "hi with a token" }] } };
  expect(await Promise.all([call(run, "tools/call", params), call(run, "tools/call", params)])).toEqual([
    expect.objectContaining(hi),
    expect.objectContaining(hi),
  ]);
  expect(starts()).toBe(2);
  run.end();
  expect(await call(run, "tools/list")).toBe(401);
});

test("the values of a relayed server stay hidden", async () => {
  await first();
  const { mcp } = join_();
  expect(JSON.stringify(mcp.servers)).not.toContain("probe-secret-value");
  expect(mcp.secrets()).toContain("probe-secret-value");
});

test("shutdown interrupts discovery while the stdio server is stalled listing tools", async () => {
  const script = join(folder, "stall.ts");
  await Bun.write(
    script,
    `
    for await (const line of console) {
      const { id, method } = JSON.parse(line);
      if (method === "initialize") {
        console.log(JSON.stringify({ id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } }));
      }
      if (method === "tools/list") await Bun.write("listing", "ready");
    }
  `,
  );
  const run = join_(server([script]));
  try {
    run.mcp.report(connected);
    const until = performance.now() + 2500;
    while (!existsSync(join(folder, "listing"))) {
      if (performance.now() >= until) throw Error("The fake server did not receive tools/list.");
      await Bun.sleep(10);
    }
  } finally {
    run.end();
    await relay.close();
  }
  expect(await relay.learned()).toEqual([]);
}, 5000);

test("the agent starts a server itself that is new, changed, old or cannot be relayed", async () => {
  const direct = (run: Run) => run.mcp.servers[0].transport.type === "stdio";
  expect(direct(join_())).toBeTrue();
  await first();
  expect(direct(join_())).toBeFalse();
  expect(direct(join_(server(), "codex"))).toBeTrue();
  expect(direct(join_(server([probe, "other"])))).toBeTrue();
  now = 4 * 60 * 60_000;
  expect(direct(join_())).toBeTrue();
  // It lists its tools one page at a time.
  const paged = server([repoPath("packages/mcp/src/fixtures/app-server.ts")]);
  await first(paged);
  expect(direct(join_(paged))).toBeTrue();
});

test("a server that no longer starts fails the call and is given back to the agent", async () => {
  const script = join(folder, "server.ts");
  await Bun.write(script, Bun.file(probe));
  await first(server([script]));
  const run = join_(server([script]));
  await rm(script);
  expect((await call(run, "tools/call", { name: "echo" })).error.message).toBe("The server stopped.");
  expect(join_(server([script])).mcp.servers[0].transport.type).toBe("stdio");
});

test("only the run's own token and no page reaches a server", async () => {
  await first();
  const { transport } = join_().mcp.servers[0];
  if (transport.type !== "http") throw Error("Not relayed");
  const send = (headers: Record<string, string>) =>
    relay.fetch(new Request(transport.url, { method: "POST", headers, body: "{}" }));
  const authorization = transport.headers[0].value;
  expect((await send({ authorization: "Bearer other" })).status).toBe(401);
  expect((await send({ authorization, origin })).status).toBe(403);
  expect((await send({ authorization })).status).toBe(400);
});
