import { expect, test } from "bun:test";
import { join } from "node:path";
import { createCodexPool, runAgentWith, type AgentEvent, type Steer } from ".";

function fixture() {
  const pool = createCodexPool();
  function start(label: string, account = "default", sessionId?: string) {
    const stop = new AbortController();
    const seen: AgentEvent[] = [];
    const approvals: string[] = [];
    const ready = Promise.withResolvers<string>();
    let steer: Steer | undefined;
    let session = "";
    const done = runAgentWith(
      {
        provider: "codex",
        cwd: import.meta.dir,
        access: "approval-required",
        prompt: label,
        codexPool: { pool, account },
        sessionId,
        signal: stop.signal,
        steering: (next) => {
          steer = next;
        },
        ask: async ({ detail }) => {
          approvals.push(detail);
          return { allow: true };
        },
        mcp: {
          report: () => {},
          servers: [
            {
              name: "w-code",
              app: true,
              transport: {
                type: "http",
                url: "http://localhost/mcp",
                headers: [
                  { name: "Authorization", value: "Bearer " + label + "-secret-token", sensitive: true },
                ],
              },
            },
          ],
        },
      },
      (event) => {
        seen.push(event);
        if (event.type === "session") session = event.value;
        if (event.type === "text") ready.resolve(session);
      },
      [process.execPath, join(import.meta.dir, "fixtures/shared-codex.ts")],
    ).then(
      () => "ok",
      (error: Error) => error.message,
    );
    void done.then((result) => ready.reject(Error(result)));
    return {
      seen,
      approvals,
      ready: ready.promise,
      done,
      stop: () => stop.abort(),
      finish: (text = "finish") => steer!(text),
    };
  }
  return { pool, start };
}

test("Codex shares initialization and routes tokens, approvals, cancellation and nested output", async () => {
  const { pool, start } = fixture();
  try {
    const first = start("first");
    const second = start("second");
    const other = start("other", "different");
    const [a, b, c] = await Promise.all([first.ready, second.ready, other.ready]);
    expect(a).not.toBe(b);
    expect(a.split("-")[0]).toBe(b.split("-")[0]);
    expect(a.split("-")[0]).not.toBe(c.split("-")[0]);
    expect(first.approvals).toEqual(["echo first"]);
    expect(second.approvals).toEqual(["echo second"]);
    first.stop();
    expect(await first.done).toContain("Aborted");
    const resumed = start("again", "default", a);
    expect(await resumed.ready).toBe(a);
    expect(resumed.approvals).toEqual(["echo again"]);
    await Promise.all([second.finish(), other.finish(), resumed.finish()]);
    expect(await Promise.all([second.done, other.done, resumed.done])).toEqual(["ok", "ok", "ok"]);
    expect(second.seen.filter((event) => event.type === "subagentText")).toEqual([
      { type: "subagentText", agent: "sub-" + b, value: "child second" },
    ]);
    expect(JSON.stringify(second.seen)).not.toContain("first");
    expect(JSON.stringify(second.seen)).not.toContain("secret-token");
  } finally {
    await pool.close();
  }
});
test("closing the host ends every subscriber even while a turn is waiting", async () => {
  const { pool, start } = fixture();
  const a = start("first");
  const b = start("second");
  try {
    await Promise.all([a.ready, b.ready]);
  } finally {
    await pool.close();
  }
  expect(await a.done).toContain("disconnected");
  expect(await b.done).toContain("disconnected");
});

test("a dead Codex process fails its subscribers and the next turn starts a fresh process", async () => {
  const { pool, start } = fixture();
  try {
    const one = start("one"),
      two = start("two");
    const [id] = await Promise.all([one.ready, two.ready]);
    await one.finish("crash");
    expect(await one.done).toContain("disconnected");
    expect(await two.done).toContain("disconnected");
    const next = start("next");
    expect((await next.ready).split("-")[0]).not.toBe(id.split("-")[0]);
    await next.finish();
    expect(await next.done).toBe("ok");
  } finally {
    await pool.close();
  }
});
