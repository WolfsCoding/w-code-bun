import { expect, test } from "bun:test";
import { agentServer, agentTool, type Caller } from "./agentServer";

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
