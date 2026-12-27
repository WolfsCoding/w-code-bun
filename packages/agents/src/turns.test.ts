import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accessModes } from "./access";
import { approvalForm } from "./codex";
import { allowRules } from "./codexRules";
import {
  agentCommands,
  runAgentWith,
  type Access,
  type AgentCommand,
  type AgentEvent,
  type AgentRequest,
  type Provider,
  type RunInput,
} from ".";

const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");
async function run(provider: Provider, mode: string, extra: Partial<RunInput> = {}) {
  const events: AgentEvent[] = [];
  const error = await runAgentWith(
    {
      provider,
      cwd: import.meta.dir,
      prompt: "hi",
      access: "approval-required",
      signal: new AbortController().signal,
      ...extra,
    },
    (event) => events.push(event),
    [process.execPath, fake, provider, mode],
  ).then(
    () => undefined,
    (failure: Error) => failure.message,
  );
  const of = <T extends AgentEvent["type"]>(type: T) =>
    events.filter((event): event is AgentEvent & { type: T } => event.type === type);
  const text = of("text")
    .map((event) => event.value)
    .join("");
  return { events, error, of, text };
}

test("lists each agent's own commands and skills, and none that the thread's mode cannot run", async () => {
  const list = (provider: Provider, access: Access) =>
    agentCommands(provider, { cwd: import.meta.dir, access, signal: AbortSignal.timeout(20000) }, [
      process.execPath,
      fake,
      provider,
      "commands",
    ]);
  const tidy = { name: "tidy", skill: true };
  expect(await list("codex", "approval-required")).toMatchObject([
    { name: "compact" },
    { name: "goal" },
    { ...tidy, description: "Tidy the code" },
  ]);
  const claude = [
    { ...tidy, description: "Tidy the code (user)", hint: "[files]" },
    { name: "compact", description: "Free up context", hint: "<instructions>" },
  ];
  expect(await list("claude", "auto-accept-edits")).toEqual(claude as AgentCommand[]);
  expect((await list("claude", "full-access")).map((command) => command.name)).toEqual([
    "tidy",
    "compact",
    "goal",
  ]);
});

describe("codex", () => {
  test("asks before edits and commands as the thread's mode says", async () => {
    // Codex runs a command inside the sandbox by itself. The fake's command wants out of it.
    const asks = {
      "approval-required": [true, true],
      "auto-accept-edits": [false, true],
      auto: [false, false],
      "full-access": [false, false],
    };
    for (const access of accessModes)
      for (const [i, mode] of ["requests", "command"].entries()) {
        const asked: AgentRequest[] = [];
        const ask = async (request: AgentRequest) => {
          asked.push(request);
          return { allow: true };
        };
        const { of, error } = await run("codex", mode, { access, ask });
        expect(error).toBeUndefined();
        expect(asked).toHaveLength(Number(asks[access][i]));
        expect(of("tool").at(-1)?.value.status).toBe("completed");
        expect(of("patches").map(({ value }) => value.step)).toEqual(mode === "command" ? [] : ["act"]);
        if (asked.length)
          expect(asked[0]).toMatchObject(
            mode === "command"
              ? { name: "Command", detail: "bun test" }
              : { name: "Edit", detail: "src/search.ts\n-left\n+right" },
          );
      }
  });

  test("only Full access accepts a command review without a card, for that command alone", async () => {
    const asked: AgentRequest[] = [];
    const review = (access: Access, params = {}) =>
      run("codex", "command-review", {
        access,
        prompt: JSON.stringify(params),
        ask: async (request) => {
          asked.push(request);
          return { allow: false };
        },
      });
    expect((await review("full-access")).text).toBe("accept");
    expect(asked).toHaveLength(0);
    for (const access of accessModes) {
      if (access === "full-access") continue;
      expect((await review(access)).text).toBe("decline");
      expect(asked.pop()?.name).toBe("Command");
    }
    for (const params of [
      { kind: "writeStdin" },
      { kind: "humanCommand" },
      { additionalPermissions: { network: { enabled: true } } },
    ]) {
      expect((await review("full-access", params)).text).toBe("decline");
      expect(asked.pop()?.name).toBe("Command");
    }
    const network = await review("full-access", { networkApprovalContext: { host: "example.com" } });
    expect(network.text).toBe("decline");
    expect(asked.pop()?.name).toBe("Network access");
  });

  test("the same request can be recognized in a later turn, and says what allowing it covers", async () => {
    const asked: AgentRequest[] = [];
    const ask = async (request: AgentRequest) => {
      asked.push(request);
      return { allow: true };
    };
    for (const mode of ["command", "command", "requests", "mcp-ask"])
      await run("codex", mode, { access: "approval-required", ask });
    expect(asked.map(({ session }) => session)).toEqual([
      "this exact command",
      "this exact command",
      "every change to files in this folder, except hidden ones",
      "every use of add from notes",
    ]);
    expect(asked[0].grant).toBe(asked[1].grant!);
    expect(new Set(asked.map(({ grant }) => grant)).size).toBe(3);
  });

  test("a declined command fails, the turn goes on, and nobody to ask means no", async () => {
    for (const ask of [async () => ({ allow: false }), undefined]) {
      const { of, text } = await run("codex", "command", { ask });
      expect(of("tool").at(-1)?.value.status).toBe("failed");
      expect(text).toBe("First second");
    }
  });

  test("puts its questions to the user", async () => {
    const { text } = await run("codex", "question", {
      ask: async ({ questions }) => {
        expect(questions).toEqual([
          {
            header: "Files",
            question: "Which files?",
            options: [{ label: "Sources", description: "" }],
          },
        ]);
        return { allow: true, answers: { "Which files?": "Sources" } };
      },
    });
    expect(text).toBe("Answer: Sources");
  });

  test("shows what an MCP tool is called with", async () => {
    const { text } = await run("codex", "mcp-ask", {
      ask: async (request) => {
        expect(request).toMatchObject({
          name: "MCP tool add from notes",
          detail: 'Allow notes to run add?\n\n{\n  "text": "hi"\n}',
        });
        return { allow: true };
      },
    });
    expect(text).toBe("MCP accept");
  });

  test("an approval fills in the answer that holds once, and no form with more in it", () => {
    const choice = (options: string[]) => ({
      required: ["scope"],
      properties: { scope: { enum: options } },
    });
    expect(approvalForm({ properties: {} })).toEqual({});
    expect(approvalForm(choice(["allow_always", "allow_once"]))).toEqual({ scope: "allow_once" });
    expect(approvalForm(choice(["allow_for_session"]))).toBeUndefined();
    expect(approvalForm({ required: ["email"], properties: { email: {} } })).toBeUndefined();
  });

  test("sends images, the model and the reasoning level with the turn", async () => {
    const url = "data:image/png;base64,SGk=";
    const { text } = await run("codex", "ok", { images: [url], model: "gpt-test", effort: "high" });
    expect(text).toContain(
      `"model":"gpt-test","effort":"high","attached":[{"type":"image","url":"${url}"}]`,
    );
  });

  test("/goal keeps the run going until Codex meets the goal", async () => {
    const { text, of } = await run("codex", "ok", { prompt: "/goal ship it" });
    expect(text).toStartWith("Goal set: ship it\n\nargs=");
    expect(text).toEndWith("|prompt=ship it\n\nGoal reached");
    expect(of("status").filter((event) => event.value === "done")).toHaveLength(1);
    expect(of("goal").map((event) => event.value)).toEqual([
      { objective: "ship it", status: "active" },
      { objective: "ship it", status: "complete" },
    ]);
    const none = await run("codex", "ok", { prompt: "/goal", sessionId: "s" });
    expect(none.text).toBe("No goal set");
    expect(none.of("goal")).toEqual([{ type: "goal", value: null }]);
  });

  test("a forked session goes on in a copy, and only an existing one can be forked", async () => {
    const session = async (extra: Partial<RunInput>) =>
      (await run("codex", "ok", extra)).of("session")[0].value;
    expect(await session({ sessionId: "s", forkSession: true })).toBe("fork-of-s");
    expect(await session({ sessionId: "s" })).toBe("s");
    expect(await session({ forkSession: true })).toBe("thread-1");
  });

  test("a rewound session forgets the turns after the kept one, once", async () => {
    const root = await mkdtemp(join(tmpdir(), "wcb-rewind-"));
    const file = join(root, "sessions.json");
    const send = async (prompt: string, extra: Partial<RunInput> = {}) => {
      const events: AgentEvent[] = [];
      await runAgentWith(
        {
          provider: "codex",
          cwd: import.meta.dir,
          access: "full-access",
          signal: AbortSignal.timeout(20000),
          prompt,
          ...extra,
        },
        (event) => events.push(event),
        {
          command: [process.execPath, fake, "codex", "remember"],
          env: { FAKE_CODEX_SESSIONS: file },
        },
      );
      const value = (type: "cursor" | "session") =>
        events.findLast((event) => event.type === type)!.value as string;
      return {
        text: events.flatMap((event) => (event.type === "text" ? event.value : [])).join(""),
        usage: events.findLast((event) => event.type === "usage"),
        turn: value("cursor"),
        sessionId: value("session"),
      };
    };
    try {
      const { sessionId, turn: one } = await send("one");
      const { turn: two } = await send("two", { sessionId });
      await send("three", { sessionId });
      // A copy rewinds without touching the session itself.
      const aside = await send("aside", { sessionId, resumeSessionAt: two, forkSession: true });
      expect(aside.text).toBe("Remembers: one, two");
      const next = await send("four", { sessionId, resumeSessionAt: one });
      expect(next).toMatchObject({ text: "Remembers: one", sessionId });
      expect(next.usage).toMatchObject({ value: { input: 20 }, held: { input: 10 } });
      const after = await send("five", { sessionId });
      expect(after.text).toBe("Remembers: one, four");
      expect(after.usage).not.toHaveProperty("held");
      // Nothing came after the kept turn.
      expect((await send("six", { sessionId, resumeSessionAt: after.turn })).text).toBe(
        "Remembers: one, four, five",
      );
      expect(send("seven", { sessionId, resumeSessionAt: two })).rejects.toThrow(
        "Codex no longer has the turn",
      );
      // Codex shortens a session from before it saved them in pages only in a copy.
      const sessions = await Bun.file(file).json();
      sessions[sessionId].historyMode = "legacy";
      await Bun.write(file, JSON.stringify(sessions));
      const copy = await send("eight", { sessionId, resumeSessionAt: next.turn });
      expect(copy.text).toBe("Remembers: one, four");
      expect(copy.sessionId).not.toBe(sessionId);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 20000);

  test("/compact compacts a session, and a skill goes out under its own name", async () => {
    const compacted = await run("codex", "ok", { prompt: "/compact", sessionId: "s" });
    expect(compacted.of("tool").at(-1)?.value).toMatchObject({
      name: "Compact context",
      status: "completed",
    });
    expect(compacted.text).toBe("Compacted the conversation.");
    expect((await run("codex", "ok", { prompt: "/compact" })).text).toBe(
      "There is nothing to compact yet.",
    );
    const skill = await run("codex", "ok", { prompt: "/tidy the tests" });
    expect(skill.text).toEndWith("|prompt=$tidy the tests");
    expect(skill.text).toContain('{"type":"skill","name":"tidy","path":"/skills/tidy/SKILL.md"}');
    // Anything else that starts with a slash is a message.
    expect((await run("codex", "ok", { prompt: "/tmp is full" })).text).toEndWith(
      "|prompt=/tmp is full",
    );
  });

  test("Stop interrupts the turn and rejects", async () => {
    const stop = new AbortController();
    const { error } = await run("codex", "requests", {
      signal: stop.signal,
      ask: async () => {
        stop.abort();
        return { allow: true };
      },
    });
    expect(error).toBe("Aborted");
  });

  test("saved rules that let commands run are asked about", async () => {
    const root = await mkdtemp(join(tmpdir(), "wcb-rules-"));
    try {
      const file = join(root, "config.toml");
      await Bun.write(
        join(root, "rules", "default.rules"),
        [
          "# prefix_rule(pattern=['commented'])",
          `prefix_rule(pattern=["git", "push"], decision="allow")`,
          `prefix_rule(pattern=["bun"])`,
          `prefix_rule(pattern=["rm"], decision="forbidden")`,
        ].join("\n"),
      );
      expect(await allowRules([{ name: { type: "user", file } }])).toEqual([
        `prefix_rule(pattern=["git", "push"], decision="allow")`,
        `prefix_rule(pattern=["bun"])`,
      ]);
      expect(await allowRules([{ name: { type: "user", file }, disabledReason: "x" }])).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

test("a Claude session that comes back in a looser mode is stopped", async () => {
  const resume = (access: Access, reported: string) =>
    run("claude", "loose", { access, sessionId: "s", model: reported });
  const refused = "Claude did not take the thread's permission mode, so it was stopped.";
  for (const [access, reported] of [
    ["approval-required", "acceptEdits"],
    ["auto-accept-edits", "bypassPermissions"],
    ["auto", "bypassPermissions"],
  ] as const) {
    const { error, text } = await resume(access, reported);
    expect(error).toBe(refused);
    expect(text).toBe("");
  }
  expect((await resume("approval-required", "default")).error).toBeUndefined();
  expect((await resume("full-access", "default")).error).toBeUndefined();
});

test("a run does not wait for a Codex subagent that was closed", async () => {
  const { of, text, error } = await run("codex", "lost-agent");
  expect(error).toBeUndefined();
  expect(text).toBe("Closed it");
  expect(of("subagent").at(-1)?.value.status).toBe("interrupted");
});

test("a subagent's steps and text carry its ID, and the run waits for its report", async () => {
  const seen = {
    codex: { id: "agent-1", name: "Scout", task: "Look around", report: "Found it" },
    claude: { id: "agent-1", name: "Explore", task: "Find the search code", report: "Found it" },
  };
  const texts = {
    codex: "Scout is looking\n\nScout found it",
    claude: "Explore is looking\n\nExplore found it",
  };
  for (const provider of ["codex", "claude"] as const) {
    const { of, text, error } = await run(provider, "agents");
    expect(error).toBeUndefined();
    expect(text).toBe(texts[provider]);
    expect(of("subagent").at(-1)?.value).toEqual({
      ...seen[provider],
      step: "spawn",
      status: "completed",
    });
    expect(of("subagentText")).toEqual([{ type: "subagentText", agent: "agent-1", value: "Found it" }]);
    expect(
      of("tool")
        .filter(({ value }) => value.agent === "agent-1")
        .at(-1)?.value,
    ).toMatchObject({
      id: "look",
      detail: "ls",
      status: "completed",
    });
    // The agent's own step says nothing the user should not read.
    expect(of("tool").find(({ value }) => value.output === "Internal note")).toBeUndefined();
    expect(of("status").filter((event) => event.value === "done")).toHaveLength(1);
  }
});

test("each agent's own task list is reported whenever it changes", async () => {
  const read = (status: string) => ({ text: "Read the code", status });
  const write = (status: string) => ({ text: "Write the test", status });
  const last = [read("completed"), write("running")];
  const both = [[read("running"), write("pending")], last];
  const listsOf = (events: AgentEvent[]) =>
    events.flatMap((event) => (event.type === "tasks" ? [event.value] : []));
  expect(listsOf((await run("codex", "tasks")).events)).toMatchObject(both);
  expect(listsOf((await run("claude", "todos")).events)).toMatchObject([last]);
  expect(listsOf((await run("kiro", "ok", { prompt: "plan it" })).events)).toMatchObject([last]);

  const home = await mkdtemp(join(tmpdir(), "wcb-turns-"));
  const events: AgentEvent[] = [];
  try {
    await runAgentWith(
      {
        provider: "claude",
        cwd: import.meta.dir,
        prompt: "hi",
        access: "full-access",
        signal: AbortSignal.timeout(20000),
      },
      (event) => {
        events.push(event);
        if (event.type === "tasks") void Bun.write(join(home, "tasks/go"), "");
      },
      { command: [process.execPath, fake, "claude", "tasks"], env: { CLAUDE_CONFIG_DIR: home } },
    );
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
  // The first list is what an earlier turn of the session left to do.
  expect(listsOf(events)).toMatchObject(both);
});

test("a command reports what it prints while it runs, and its whole output when that is long", async () => {
  const folder = await mkdtemp(join(tmpdir(), "wcb-turns-"));
  const events: AgentEvent[] = [];
  const more = "more\n".repeat(4000);
  try {
    const { of } = await run("codex", "output");
    expect(of("output").map((event) => event.value)).toEqual([
      "\u001b[32mone\u001b[0m\n",
      "two\n",
      "one\ntwo\n" + more,
    ]);
    await runAgentWith(
      {
        provider: "claude",
        cwd: folder,
        prompt: "hi",
        access: "full-access",
        signal: AbortSignal.timeout(20000),
      },
      (event) => {
        events.push(event);
        if (event.type === "output" && !event.whole) void Bun.write(join(folder, "go"), "");
      },
      { command: [process.execPath, fake, "claude", "output"], env: { CLAUDE_CODE_TMPDIR: folder } },
    );
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
  const green = "\u001b[32mone\u001b[0m\n";
  expect(events.filter((event) => event.type === "output")).toEqual([
    { type: "output", step: "work", value: green },
    { type: "output", step: "work", value: green + more, whole: true },
  ]);
  const last = events.findLast((event) => event.type === "tool")!.value;
  expect(last).toMatchObject({ id: "work", status: "completed" });
  expect(last.output).toStartWith(green);
  expect(last.output!.length).toBeLessThan(13000);
});

test("Claude's edits come with their patch, unless the edit failed", async () => {
  const { of } = await run("claude", "edit");
  expect(of("tool").map(({ value }) => value.id + " " + value.status)).toEqual([
    "done running",
    "done completed",
    "failed running",
    "failed failed",
  ]);
  expect(of("patches").map(({ value }) => value)).toMatchObject([
    { step: "done", files: [{ path: "/w/a.ts", status: "M" }] },
  ]);
});

test("a run reports how full the context window is", async () => {
  const codex = await run("codex", "usage");
  expect(codex.of("context").at(-1)?.value).toEqual({ used: 1000, window: 272000 });
  const claude = await run("claude", "agents");
  expect(claude.of("context").at(-1)?.value).toEqual({ used: 1207, window: 200000 });
  expect(claude.of("context").at(-2)?.value).toEqual({ used: 1207, cache: 3_600_000 });
  const compacted = await run("claude", "compact", { prompt: "/compact", sessionId: "s" });
  expect(compacted.of("context").at(-1)?.value).toEqual({ used: 2600, window: 200000 });
  expect(compacted.text).toBe("Compacted the conversation.");
});

test("a turn that hits a usage limit says which and until when", async () => {
  for (const provider of ["codex", "claude"] as const) {
    const { of, error } = await run(provider, "limit");
    expect(of("limit").map((event) => event.value)).toEqual([
      { window: "Session", resetsAt: 1_900_000_000_000 },
    ]);
    expect(error).toContain("hit your");
  }
});
