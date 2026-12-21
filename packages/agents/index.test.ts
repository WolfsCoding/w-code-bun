import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { buildArgs, runAgentWith, type AgentEvent, type Provider, type RunInput } from "./index";

const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");

function run(provider: Provider, extra: Partial<RunInput> = {}, mode = "ok") {
  const events: AgentEvent[] = [];
  const promise = runAgentWith(
    {
      provider,
      cwd: import.meta.dir,
      prompt: "hi",
      access: "read-only",
      signal: new AbortController().signal,
      ...extra,
    },
    (event) => events.push(event),
    [process.execPath, fake, provider, mode],
  );
  return { events, promise };
}

describe("runAgent", () => {
  test("distinguishes message starts from Claude text deltas and Codex commentary", async () => {
    const codex = run("codex", {}, "messages");
    const claude = run("claude", {}, "messages");
    await Promise.all([codex.promise, claude.promise]);
    expect(codex.events.filter((e) => e.type === "text")).toEqual([
      { type: "text", value: "commentary", startsMessage: true, commentary: true },
      { type: "text", value: "\n\nfinal_answer", startsMessage: true },
    ]);
    expect(claude.events.filter((e) => e.type === "text")).toEqual([
      { type: "text", value: "First", startsMessage: true },
      { type: "text", value: " second" },
      { type: "text", value: "\n\nNext", startsMessage: true },
      { type: "text", value: "\n\nblock" },
    ]);
    // Each main-thread assistant message is a rewind target. A subagent message is not.
    expect(claude.events.filter((e) => e.type === "cursor").map((e) => e.value)).toEqual([
      "uuid-1",
      "uuid-2",
    ]);
    expect(codex.events.some((e) => e.type === "cursor")).toBeFalse();
  });

  test("codex streams session, status and text", async () => {
    const { events, promise } = run("codex");
    await promise;
    expect(events[0]).toEqual({ type: "session", value: "thread-1" });
    const text = events.find((e) => e.type === "text")!.value;
    expect(text).toContain("prompt=hi");
    expect(text).toContain("sandbox_mode=read-only");
    expect(events.at(-1)).toEqual({ type: "status", value: "done" });
  });

  test("claude reassembles split lines and reports session", async () => {
    const { events, promise } = run("claude", { sessionId: "sess-0", model: "opus" });
    await promise;
    expect(events[0]).toEqual({ type: "session", value: "sess-1" });
    const text = events.find((e) => e.type === "text")!.value;
    expect(text).toContain("--resume sess-0");
    expect(text).toContain("--permission-mode dontAsk");
    expect(text).not.toContain("Write");
  });

  test("runs providers concurrently", async () => {
    const a = run("codex");
    const b = run("claude");
    await Promise.all([a.promise, b.promise]);
    expect(a.events.some((e) => e.type === "text")).toBe(true);
    expect(b.events.some((e) => e.type === "text")).toBe(true);
  });

  test("abort kills the child and rejects", async () => {
    const controller = new AbortController();
    const events: AgentEvent[] = [];
    const promise = runAgentWith(
      {
        provider: "claude",
        cwd: import.meta.dir,
        prompt: "x",
        access: "read-only",
        signal: controller.signal,
      },
      (event) => {
        events.push(event);
        if (event.type === "session") controller.abort();
      },
      [process.execPath, fake, "claude", "hang"],
    );
    await expect(promise).rejects.toThrow("Aborted");
    expect(events[0]).toEqual({ type: "session", value: "s-hang" });
  });

  test("provider-reported failures throw", async () => {
    await expect(run("codex", {}, "fail").promise).rejects.toThrow("rate limited");
    await expect(run("claude", {}, "fail").promise).rejects.toThrow("denied");
  });

  test("non-zero exit throws with stderr", async () => {
    await expect(run("codex", {}, "crash").promise).rejects.toThrow(/code 3: boom/);
  });

  test("missing CLI throws", async () => {
    const input: RunInput = {
      provider: "codex",
      cwd: ".",
      prompt: "x",
      access: "read-only",
      signal: new AbortController().signal,
    };
    await expect(runAgentWith(input, () => {}, [])).rejects.toThrow("not found");
  });
});

describe("buildArgs", () => {
  const base = { cwd: ".", prompt: "x", signal: new AbortController().signal } as const;

  test("codex resume keeps sandbox and reads stdin", () => {
    expect(
      buildArgs({ ...base, provider: "codex", access: "workspace-write", sessionId: "abc" }),
    ).toEqual([
      "exec",
      "resume",
      "--json",
      "--skip-git-repo-check",
      "--ignore-user-config",
      "-c",
      "features.plugins=false",
      "-c",
      "features.hooks=false",
      "-c",
      "sandbox_mode=workspace-write",
      "abc",
      "-",
    ]);
  });

  test("never emits bypass flags", () => {
    for (const provider of ["codex", "claude"] as const) {
      for (const access of ["read-only", "workspace-write"] as const) {
        const args = buildArgs({ ...base, provider, access }).join(" ");
        expect(args).not.toMatch(/bypass|dangerously|danger-full-access|--yolo/);
      }
    }
  });

  test("rejects unsafe tokens", () => {
    expect(() =>
      buildArgs({ ...base, provider: "claude", access: "read-only", model: "x & calc" }),
    ).toThrow("Unsafe");
    expect(() =>
      buildArgs({
        ...base,
        provider: "claude",
        access: "read-only",
        sessionId: "s",
        resumeSessionAt: "u --dangerously-skip-permissions",
      }),
    ).toThrow("Unsafe");
  });

  test("a rewound Claude session resumes at the kept message and never without a session", () => {
    const claude = { ...base, provider: "claude", access: "read-only" } as const;
    const resumeSessionAt = "0d9f1c1e-7a52-4a53-9c7e-2f1d3b6a8e10";
    expect(buildArgs({ ...claude, sessionId: "sess-0", resumeSessionAt }).slice(-4)).toEqual([
      "--resume",
      "sess-0",
      "--resume-session-at",
      resumeSessionAt,
    ]);
    expect(buildArgs({ ...claude, resumeSessionAt }).join(" ")).not.toMatch(/--resume/);
    expect(
      buildArgs({ ...base, provider: "codex", access: "read-only", sessionId: "t", resumeSessionAt }),
    ).not.toContain(resumeSessionAt);
  });
});
test("reasoning activity emits only fixed markers even for completed-only Codex items", async () => {
  for (const provider of ["codex", "claude"] as const) {
    const { events, promise } = run(provider, {}, "markers");
    await promise;
    expect(events.filter((e) => e.type === "status" && e.value === "reasoning")).toHaveLength(
      provider === "codex" ? 2 : 1,
    );
    expect(JSON.stringify(events)).not.toContain("SENTINEL");
    expect(events.filter((e) => e.type === "tool")).toHaveLength(0);
  }
});
