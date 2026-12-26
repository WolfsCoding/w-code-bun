import { Effect } from "effect";
import { expect, test } from "bun:test";
import { agentServer, agentTool, type Caller } from "./agentServer";
import { createReplies } from "./agentReplies";
import { requestSecret } from "./secretTool";

test("cancelling a tool response withdraws only its approval or secret card", async () => {
  const server = agentServer();
  let ran = false;
  server.register(
    requestSecret,
    agentTool({
      name: "publish",
      description: "",
      effect: "outside",
      fields: {},
      run: async () => {
        ran = true;
      },
    }),
  );
  const turn = new AbortController();
  const pending = new Set<string>();
  const replies = createReplies(turn.signal, (event) => {
    if (event.type === "approval" || event.type === "input") pending.add(event.value.id);
    if (event.type === "resolved") pending.delete(event.value);
  });
  const caller: Caller = {
    thread: "thread",
    turn: "turn",
    root: "/",
    provider: "codex",
    delegate: false,
    signal: turn.signal,
    access: "approval-required",
    ask: replies.ask,
  };
  const other = replies.ask({ id: "other", name: "Other", detail: "" });
  try {
    for (const params of [
      { name: "publish" },
      { name: "request_secret", arguments: { names: ["TOKEN"], reason: "Test" } },
    ]) {
      const request = new Request("http://localhost/mcp", {
        method: "POST",
        body: JSON.stringify({ id: 2, method: "tools/call", params }),
      });
      const response = await server.fetch(request, caller);
      await Bun.sleep(0);
      expect(pending.size).toBe(2);
      const id = replies.pending().find((card) => card.id !== "other")!.id;
      await response.body!.cancel();
      await Bun.sleep(0);
      expect([...pending]).toEqual(["other"]);
      expect(replies.respond(id, { allow: true })).toBeFalse();
    }
    expect(turn.signal.aborted).toBeFalse();
    expect(replies.respond("other", { allow: true })).toBeTrue();
    expect(await other).toEqual({ allow: true });
    expect(ran).toBeFalse();
  } finally {
    replies.close();
  }
});

test("dispatch checks availability for just the requested tool on every call", async () => {
  const server = agentServer();
  const offered: string[] = [];
  let allowed = false;
  for (const name of ["first", "last"]) {
    server.register(
      agentTool({
        name,
        description: "",
        effect: "read",
        fields: {},
        offered: () => {
          offered.push(name);
          return allowed;
        },
        run: async () => "ran tool",
      }),
    );
  }
  const caller = { signal: new AbortController().signal } as Caller;
  async function call() {
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      body: JSON.stringify({ id: 1, method: "tools/call", params: { name: "last" } }),
    });
    return (await server.fetch(request, caller)).text();
  }
  expect(await call()).toContain("no tool named last");
  allowed = true;
  expect(await call()).toContain("ran tool");
  expect(offered).toEqual(["last", "last"]);
});

test("a call is checked once, and again only after the user answered", async () => {
  const server = agentServer();
  const checks: string[] = [];
  server.register(
    agentTool({
      name: "publish",
      description: "",
      effect: "outside",
      fields: {},
      check: async () => ({ version: checks.push("check") }),
      run: async (_, __, ___, { version }) => `published ${version}`,
    }),
  );
  const call = async (access: Caller["access"], allow = true) => {
    const caller = {
      ...{ thread: "t", root: "/", access, signal: new AbortController().signal },
      ask: async () => {
        checks.push("ask");
        return { allow };
      },
    } as Partial<Caller> as Caller;
    const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "publish" } };
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      body: JSON.stringify(body),
    });
    const answer = await (await server.fetch(request, caller)).text();
    return { answer, checks: checks.splice(0) };
  };
  const unasked = await call("full-access");
  expect(unasked.checks).toEqual(["check"]);
  expect(unasked.answer).toContain("published 1");
  const asked = await call("approval-required");
  expect(asked.checks).toEqual(["check", "ask", "check"]);
  expect(asked.answer).toContain("published 3");
  expect((await call("approval-required", false)).checks).toEqual(["check", "ask"]);
});

test("native handlers compose through the approval recheck and return wire errors", async () => {
  const events: string[] = [];
  const fallback = async (): Promise<never> => {
    throw Error("wrong adapter");
  };
  const server = agentServer();
  server.register(
    agentTool({
      name: "native",
      fields: {},
      description: "",
      check: Object.assign(async () => 0, {
        effect: () => Effect.sync(() => events.push("check")),
      }),
      effect: Object.assign(async () => "read" as const, {
        effect: () =>
          Effect.sync(() => {
            events.push("reach");
            return "outside" as const;
          }),
      }),
      run: Object.assign(fallback, { effect: () => Effect.fail(Error("rejected by tool")) }),
    }),
  );
  const caller = {
    access: "approval-required",
    signal: new AbortController().signal,
    ask: async () => {
      events.push("ask");
      return { allow: true };
    },
  } as Partial<Caller> as Caller;
  const response = await server.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      body: JSON.stringify({ id: 8, method: "tools/call", params: { name: "native" } }),
    }),
    caller,
  );
  const wire = await response.text();
  expect(events).toEqual(["check", "reach", "ask", "check"]);
  expect(wire).toContain('"isError":true');
  expect(wire).toContain("rejected by tool");
});
