import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  buildArgs,
  runAgentWith,
  type AgentEvent,
  type Provider,
  type RunAccess,
  type RunInput,
} from "./index";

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

  test("usage counts every processed token and names the cached and reasoning parts", async () => {
    const codex = run("codex", {}, "usage");
    const claude = run("claude", {}, "usage");
    await Promise.all([codex.promise, claude.promise]);
    expect(codex.events.find((e) => e.type === "usage")?.value).toEqual({
      input: 1200,
      output: 300,
      cachedInput: 800,
      reasoning: 100,
    });
    // Claude reports cache reads and writes outside input_tokens.
    expect(claude.events.find((e) => e.type === "usage")?.value).toEqual({
      input: 1000,
      output: 250,
      cachedInput: 900,
      cacheWrite: 60,
      model: "claude-test-1",
    });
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
    expect(text).toContain("--permission-mode manual --permission-prompts none");
    expect(text).not.toContain("Write");
  });

  test("only Claude is told of attached folders, and a cmd shim gets none it would act on", async () => {
    const folders = ["C:\\shared & more", "C:\\lib"];
    const claude = run("claude", { folders });
    const codex = run("codex", { folders });
    await Promise.all([claude.promise, codex.promise]);
    const text = (events: AgentEvent[]) => events.find((e) => e.type === "text")!.value;
    expect(text(claude.events)).toContain("--add-dir C:\\shared & more C:\\lib --tools");
    expect(text(codex.events)).not.toContain("shared");
    const shim = runAgentWith(
      {
        provider: "claude",
        cwd: import.meta.dir,
        prompt: "hi",
        access: "read-only",
        signal: new AbortController().signal,
        folders,
      },
      () => {},
      ["claude.cmd"],
    );
    await expect(shim).rejects.toThrow("cannot open the attached folder C:\\shared & more");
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
    const claude = run("claude", {}, "fail");
    await expect(claude.promise).rejects.toThrow("denied");
    // The tokens of a failed turn were spent all the same.
    expect(claude.events.find((e) => e.type === "usage")?.value).toEqual({
      input: 530,
      output: 20,
      cachedInput: 500,
    });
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
      buildArgs({ ...base, provider: "codex", access: "auto-accept-edits", sessionId: "abc" }, "linux"),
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
      "-c",
      "approval_policy=never",
      "abc",
      "-",
    ]);
  });

  test("codex runs each permission mode in its sandbox, on new and resumed sessions", () => {
    const settings = (access: RunAccess, platform: NodeJS.Platform, sessionId?: string) => {
      const args = buildArgs({ ...base, provider: "codex", access, sessionId }, platform);
      return args.filter((arg, i) => args[i - 1] === "-c" && !arg.startsWith("features."));
    };
    // `codex exec` rejects a request for the user, so only Auto leaves requests on, for its reviewer.
    const expected: Record<RunAccess, string[]> = {
      "read-only": ["sandbox_mode=read-only", "approval_policy=never"],
      "approval-required": ["sandbox_mode=read-only", "approval_policy=never"],
      "auto-accept-edits": ["sandbox_mode=workspace-write", "approval_policy=never"],
      auto: [
        "sandbox_mode=workspace-write",
        "approval_policy=on-request",
        "approvals_reviewer=auto_review",
      ],
      "full-access": ["sandbox_mode=danger-full-access", "approval_policy=never"],
    };
    for (const access of Object.keys(expected) as RunAccess[]) {
      expect(settings(access, "linux")).toEqual(expected[access]);
      expect(settings(access, "darwin", "abc")).toEqual(expected[access]);
      // Windows has no writable sandbox unless one is named.
      expect(settings(access, "win32")).toEqual([
        ...expected[access],
        ...(access === "auto-accept-edits" || access === "auto" ? ["windows.sandbox=unelevated"] : []),
      ]);
      const args = buildArgs({ ...base, provider: "codex", access }, "win32").join(" ");
      expect(args).not.toMatch(/--dangerously|--yolo|--approve-for-me/);
    }
  });

  test("claude runs each permission mode restricted, asking the host for what the mode leaves open", () => {
    const read = "Read,Grep,Glob,LS";
    const all = read + ",Edit,MultiEdit,Write,NotebookEdit,Bash,PowerShell";
    // Permission mode, the tools Claude gets, and the tools that never ask.
    const expected: Record<RunAccess, [string, string, string]> = {
      "read-only": ["manual", read, read],
      "approval-required": ["manual", all, read],
      "auto-accept-edits": ["acceptEdits", all, read],
      auto: ["auto", all, read],
      // Restricted mode refuses bypassPermissions. Every tool is allowed instead.
      "full-access": ["manual", all, all],
    };
    for (const access of Object.keys(expected) as RunAccess[]) {
      const [mode, tools, unprompted] = expected[access];
      const input = { ...base, provider: "claude", access } as const;
      const asking = buildArgs({ ...input, ask: async () => ({ allow: false }) });
      const alone = buildArgs(input);
      const value = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
      for (const args of [asking, alone]) {
        expect(args).toContain("--restricted");
        expect(value(args, "--permission-mode")).toBe(mode);
        expect(value(args, "--allowedTools")).toBe(unprompted);
        expect(args.join(" ")).not.toMatch(/bypassPermissions|dangerously/);
      }
      expect(value(asking, "--tools")).toBe(tools + ",AskUserQuestion");
      expect(value(asking, "--permission-prompts")).toBe("host");
      expect(value(asking, "--permission-prompt-tool")).toBe("stdio");
      expect(value(alone, "--tools")).toBe(tools);
      // With nobody to answer, Claude denies what it would have asked about.
      expect(value(alone, "--permission-prompts")).toBe("none");
      expect(alone).not.toContain("--permission-prompt-tool");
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

  test("a forked session leaves the original alone, and only an existing one can be forked", () => {
    const codex = { ...base, provider: "codex", access: "read-only", forkSession: true } as const;
    expect(buildArgs({ ...codex, sessionId: "abc" }).slice(0, 2)).toEqual(["exec", "fork"]);
    expect(buildArgs(codex)).not.toContain("fork");
    const claude = { ...codex, provider: "claude" } as const;
    expect(buildArgs({ ...claude, sessionId: "abc" }).slice(-3)).toEqual([
      "--resume",
      "abc",
      "--fork-session",
    ]);
    expect(buildArgs(claude)).not.toContain("--fork-session");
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
