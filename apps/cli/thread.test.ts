import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { startHost } from "../../packages/host";
import type { AgentEvent, RunInput } from "../../packages/agents";
import { scriptedAgent } from "../../scripts/fixtures/agentFixture";
import { fixture } from "../../scripts/fixtures/fixture";

// Every command is a process of its own.
setDefaultTimeout(30_000);
let project: Awaited<ReturnType<typeof fixture>>;
let agent: ReturnType<typeof scriptedAgent>;
let host: ReturnType<typeof startHost>;

function start() {
  host = startHost({
    root: project.root,
    database: project.database,
    assets: resolve(import.meta.dir, "../../examples/frontend"),
    remote: {
      profile: project.profile,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
    },
    async run(input: RunInput, emit: (event: AgentEvent) => void) {
      if (input.prompt.endsWith("FAIL")) throw Error("The model is gone.");
      if (!input.prompt.endsWith("ASK")) return agent.run(input, emit);
      const { answers } = await input.ask!({
        ...{ id: "color", name: "Question", detail: "" },
        questions: [{ question: "Which color?", options: [{ label: "Red" }, { label: "Blue" }] }],
      });
      emit({ type: "text", value: "It is " + answers!["Which color?"], startsMessage: true });
    },
  });
}
async function thread(args: string[], input = "", cwd = join(project.root, "src")) {
  const child = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "main.ts"),
      "thread",
      ...args,
      "--profile",
      project.profile,
    ],
    { cwd, stdin: Buffer.from(input), stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const [out, error] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code: await child.exited, out: out.trim(), error: error.trim() };
}

beforeEach(async () => {
  project = await fixture();
  agent = scriptedAgent();
  start();
});
afterEach(async () => {
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test("a script starts a thread from a path in the project, reads it and goes on with it", async () => {
  const { code, out: id } = await thread(
    ["start", ".", "-", "--provider", "claude"],
    "SAY One\nHOLD it",
  );
  expect(code).toBe(0);
  expect(id).toMatch(/^[\da-f-]{36}$/);
  expect(await thread(["list"])).toMatchObject({ out: expect.stringContaining(id + "  working") });
  // It goes into the running turn when the agent takes it there, which this one does not.
  expect(await thread(["send", id, "More"])).toMatchObject({
    code: 1,
    error: expect.stringContaining("takes no message now"),
  });
  agent.release("it");

  const sent = await thread(["send", id, "SAY Two", "--wait", "--json"]).then((first) =>
    // The first turn can still be ending.
    first.code ? thread(["send", id, "SAY Two", "--wait", "--json"]) : first,
  );
  expect(JSON.parse(sent.out)).toMatchObject({ thread: id, status: "completed", reply: "Two\n" });
  const shown = await thread(["show", id, "--messages", "2"]);
  expect(shown.out).toContain(id + "  completed  claude");
  expect(shown.out).toEndWith("[user]\nSAY Two\n\n[assistant]\nTwo");
  expect(shown.out).not.toContain("[user]\nSAY One");

  await host.close();
  start();
  expect((await thread(["list", "--project", project.root])).out).toContain(id + "  completed");
});

test("--wait tells a script how the run ended", async () => {
  const done = await thread(["start", ".", "SAY Fine.", "--wait"]);
  expect(done).toEqual({ code: 0, out: "Fine.", error: "" });
  const failed = await thread(["start", ".", "FAIL", "--wait"]);
  expect(failed).toEqual({ code: 1, out: "", error: "The run failed: The model is gone." });

  const asks = await thread(["start", ".", "ASK", "--wait", "--json"]);
  const { thread: id, status } = JSON.parse(asks.out);
  expect([asks.code, status]).toEqual([2, "needs input"]);
  expect((await thread(["list"])).out).toContain(id + "  needs input");
  expect(await thread(["send", id, "Blue", "--wait"])).toMatchObject({ code: 0, out: "It is Blue" });
});

test("configure shows and saves who works on a thread", async () => {
  const { out: id } = await thread(["start", ".", "HOLD on", "--provider", "claude", "--title", "Mine"]);
  expect((await thread(["show", id])).out).toStartWith("Mine\n");
  expect((await thread(["configure", id])).out).toBe("claude");
  expect((await thread(["configure", id, "--model", "claude-opus-5-6"])).out).toBe(
    "claude/claude-opus-5-6",
  );
  const moved = ["configure", id, "--provider", "codex", "--effort", "high"];
  expect((await thread(moved)).error).toContain("once it is done");
  agent.release("on");
  expect((await thread(["send", id, "SAY Go", "--wait"])).out).toBe("Go");
  expect(agent.inputs.at(-1)).toMatchObject({ provider: "claude", model: "claude-opus-5-6" });
  expect((await thread(moved)).out).toBe("codex  effort=high");
  await thread(["send", id, "SAY Again", "--wait"]);
  const last = agent.inputs.at(-1)!;
  expect(last).toMatchObject({ provider: "codex", model: undefined, effort: "high" });
  // Another provider knows nothing of the session, so it gets the conversation.
  expect(last.sessionId).toBeUndefined();
  expect(last.prompt).toContain("Earlier conversation for context:");
});

test("what cannot work is refused with a reason", async () => {
  const outside = await thread(["start", project.profile, "Hello"]);
  expect(outside).toMatchObject({ code: 1, error: expect.stringContaining("w-code open") });
  expect((await thread(["start", ".", "Hello", "--provider", "nobody"])).error).toContain("codex (");
  expect((await thread(["start", ".", "Hello", "--worktree", "main"])).code).toBe(1);
  expect((await thread(["show", "nothing"])).error).toContain("no thread");
  expect((await thread(["dance"])).error).toContain("start|send|show|list|configure");
  expect(agent.inputs).toEqual([]);
});
