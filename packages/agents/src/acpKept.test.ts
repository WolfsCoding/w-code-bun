import { expect, test } from "bun:test";
import { join } from "node:path";
import type { ReadyServer } from "@w-code/mcp";
import { keptAgents } from "./acpKept";
import { endKept, runAgentWith, type RunInput } from ".";

const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");
const launch = { command: [process.execPath, fake, "acp", "forgetful"], args: ["acp"] };

async function say(prompt: string, extra: Partial<RunInput> = {}, heard = () => {}) {
  let text = "";
  let sessionId: string | undefined;
  await runAgentWith(
    {
      ...{ provider: "acp", cwd: import.meta.dir, prompt, access: "full-access", thread: "thread-1" },
      signal: new AbortController().signal,
      ...extra,
    },
    (event) => {
      if (event.type === "text") {
        text += event.value;
        heard();
      }
      if (event.type === "session") sessionId = event.value;
    },
    launch,
  );
  return { text, sessionId };
}

const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "no failure",
    (error: Error) => error.message,
  );

test("an agent that cannot open a session again waits for the next turn", async () => {
  const { sessionId } = await say("how many");
  expect((await say("how many", { sessionId })).text).toStartWith("Turn 2 of process");
  // Another folder is another agent, and the one before is gone with its conversation.
  expect(await failureOf(say("how many", { sessionId, cwd: join(import.meta.dir, "../..") }))).toContain(
    "Start a new thread",
  );
  await say("how many");
  endKept("thread-1");
  expect(await failureOf(say("how many", { sessionId }))).toContain("Start a new thread");
});

test("a stopped turn leaves the agent its session", async () => {
  const { sessionId } = await say("how many");
  const stop = new AbortController();
  const waiting = say("wait", { sessionId, signal: stop.signal }, () => stop.abort());
  expect(await failureOf(waiting)).toBe("Aborted");
  expect((await say("how many", { sessionId })).text).toStartWith("Turn 3 of process");
  endKept("thread-1");
});

test("W Code's own tools reach it over a program, with the token of each turn", async () => {
  const valid = new Set<string>();
  const seen: string[] = [];
  const server = Bun.serve({
    ...{ port: 0, hostname: "127.0.0.1" },
    async fetch(request) {
      const token = request.headers.get("authorization") ?? "";
      if (!valid.has(token)) return new Response(null, { status: 401 });
      const { id, method, params } = (await request.json()) as {
        id: number;
        method: string;
        params: { name: string };
      };
      if (method === "initialize") return Response.json({ jsonrpc: "2.0", id, result: {} });
      seen.push(token);
      const result = { content: [{ type: "text", text: "Ran " + params.name }] };
      const data = `: working\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`;
      return new Response(data, { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  const mcp = (token: string): RunInput["mcp"] => {
    const headers = [{ name: "Authorization", value: "Bearer " + token, sensitive: true }];
    const url = server.url.origin + "/mcp";
    const own: ReadyServer = { name: "w-code", app: true, transport: { type: "http", url, headers } };
    return { servers: [own], report: () => {} };
  };
  try {
    valid.add("Bearer first-token");
    const { text, sessionId } = await say("list projects", { mcp: mcp("first-token") });
    expect(text).toBe("Ran list_projects");
    valid.clear();
    valid.add("Bearer second-token");
    const next = await say("list projects", { sessionId, mcp: mcp("second-token") });
    expect(next.text).toBe("Ran list_projects");
    expect(seen).toEqual(["Bearer first-token", "Bearer second-token"]);
    const late = await say("list projects", { sessionId, mcp: mcp("ended-token") });
    expect(late.text).toBe("Error: W Code answered with status 401.");
  } finally {
    endKept("thread-1");
    await server.stop(true);
  }
});

test("a kept agent ends when it is not needed for a while, and is forgotten when it dies", async () => {
  const kept = keptAgents<string>(1);
  const closed = Promise.withResolvers<void>();
  const entry = { session: "s", key: "k", agent: "a", stop() {} };
  kept.keep("idle", { ...entry, closed: new Promise(() => {}), close: async () => closed.resolve() });
  await closed.promise;
  expect(kept.take("idle", "k", "s")).toBeUndefined();

  const long = keptAgents<string>();
  const died = Promise.withResolvers<void>();
  const cleaned = Promise.withResolvers<void>();
  long.keep("dead", { ...entry, closed: died.promise, close: async () => cleaned.resolve() });
  died.resolve();
  await cleaned.promise;
  expect(long.take("dead", "k", "s")).toBeUndefined();
});
