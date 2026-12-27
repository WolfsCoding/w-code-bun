import { buildArgs } from "./fixtures/args";
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import type { ReadyServer } from "@w-code/mcp";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accessModes } from "./access";
import { initialize, modeHook, projectSetup, skillCommand } from "./claudeSetup";
import { permissionsFor, threadConfig } from "./codex";
import { runAgentWith, type AgentEvent, type Provider, type RunAccess, type RunInput } from ".";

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
    // Codex rewinds to a turn.
    expect(codex.events.filter((e) => e.type === "cursor").map((e) => e.value)).toEqual(["turn-1"]);
  });

  test("an answer that Claude starts over is whole and apart from the one that was cut off", async () => {
    for (const mode of ["retry", "fallback"]) {
      const { events, promise } = run("claude", {}, mode);
      await promise;
      expect(events.filter((e) => e.type === "text")).toEqual([
        { type: "text", value: "The answer", startsMessage: true },
        { type: "text", value: "\n\nThe answer is 4.", startsMessage: true },
      ]);
    }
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
    expect(text).toContain(`"sandboxPolicy":{"type":"readOnly"`);
    expect(events.at(-1)).toEqual({ type: "status", value: "done" });
  });

  test("claude reassembles split lines and reports session", async () => {
    const { events, promise } = run("claude", { sessionId: "sess-0", model: "opus" });
    await promise;
    expect(events[0]).toEqual({ type: "session", value: "sess-1" });
    const text = events.find((e) => e.type === "text")!.value;
    expect(text).toContain("--resume sess-0");
    expect(text).toContain("--permission-mode manual");
    expect(text).not.toContain("Write");
  });

  test("only Claude is told of attached folders, and a cmd shim gets none it would act on", async () => {
    const folders = ["C:\\shared & more", "C:\\lib"];
    const claude = run("claude", { folders });
    const codex = run("codex", { folders });
    await Promise.all([claude.promise, codex.promise]);
    const text = (events: AgentEvent[]) => events.find((e) => e.type === "text")!.value;
    expect(text(claude.events)).toContain("--add-dir C:\\shared & more C:\\lib --restricted");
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
    await expect(shim).rejects.toThrow("cannot open the folder C:\\shared & more");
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
    await expect(runAgentWith(input, () => {}, [])).rejects.toThrow("not installed");
  });
});

describe("buildArgs", () => {
  const base = { cwd: ".", prompt: "x", signal: new AbortController().signal } as const;

  test("codex runs hooks, plugins, apps and notifications with full access only", () => {
    const off = ["features.hooks=false", "features.plugins=false", "features.apps=false", "notify=[]"];
    for (const access of [...accessModes, "read-only"] as const) {
      const args = buildArgs({ ...base, provider: "codex", access, sessionId: "abc" });
      expect(args[0]).toBe("app-server");
      for (const setting of off) expect(args.includes(setting)).toBe(access !== "full-access");
    }
  });

  test("codex runs each permission mode in its sandbox and asks as the mode says", () => {
    const ask = async () => ({ allow: false });
    const expected: Record<RunAccess, [sandbox: string, policy: unknown, reviewer: string]> = {
      "read-only": ["readOnly", "never", "user"],
      "approval-required": ["readOnly", "untrusted", "user"],
      "auto-accept-edits": ["workspaceWrite", "on-request", "user"],
      auto: ["workspaceWrite", "on-request", "auto_review"],
      // Full access asks about nothing but the questions that MCP servers put themselves.
      "full-access": [
        "dangerFullAccess",
        {
          granular: {
            mcp_elicitations: true,
            request_permissions: false,
            rules: false,
            sandbox_approval: false,
            skill_approval: false,
          },
        },
        "user",
      ],
    };
    for (const access of Object.keys(expected) as RunAccess[]) {
      const [type, approvalPolicy, approvalsReviewer] = expected[access];
      const asking = permissionsFor({ access, ask });
      expect(asking).toMatchObject({ sandboxPolicy: { type }, approvalPolicy, approvalsReviewer });
      // With nobody to answer, only Auto still asks, because it has its own reviewer.
      expect(permissionsFor({ access }).approvalPolicy).toBe(access === "auto" ? "on-request" : "never");
      // The folders the user added to the project are open to it where the project itself is.
      const { sandboxPolicy } = permissionsFor({ access, ask, tracked: ["C:\\lib"] });
      expect("writableRoots" in sandboxPolicy).toBe(type === "workspaceWrite");
    }
  });

  test("Codex only uses an async compaction threshold on app servers that accept it", () => {
    const feature = (version: string, enabled = true) =>
      threadConfig({}, { access: "approval-required", backgroundCompactionEnabled: enabled },
        "linux", "codex/" + version)["features.async_compaction"];
    expect(feature("0.163.0", false)).toBeUndefined();
    expect(feature("0.162.0")).toBe(true);
    expect(feature("0.163.0-alpha.1")).toBe(true);
    expect(feature("0.163.0")).toEqual({ enabled: true, model_async_compact_threshold_percent: 85 });
  });

  test("codex takes back what the user's own servers may do unasked, except with full access", () => {
    const config = {
      mcp_servers: {
        docs: { tools: { search: { approval_mode: "approve" } }, approvals_reviewer: "x" },
      },
    };
    const own: ReadyServer = {
      name: "w-code",
      app: true,
      transport: { type: "http", url: "", headers: [] },
    };
    const all = { mcp_servers: { ...config.mcp_servers, "w-code": {} } };
    const mcp = { servers: [own], report: () => {} };
    expect(threadConfig(all, { access: "approval-required", mcp }, "linux")).toEqual({
      mcp_optional_startup_grace_ms: 10000,
      "mcp_servers.docs.default_tools_approval_mode": "prompt",
      "mcp_servers.docs.tools.search.approval_mode": "prompt",
      "mcp_servers.docs.approvals_reviewer": "user",
    });
    expect(threadConfig(config, { access: "full-access" }, "linux")).toEqual({
      mcp_optional_startup_grace_ms: 10000,
    });
    // With skills of W Code, Codex also starts no server but the ones W Code gives.
    expect(threadConfig(all, { access: "full-access", mcp, skills: "/skills" }, "linux")).toEqual({
      mcp_optional_startup_grace_ms: 10000,
      "mcp_servers.docs.enabled": false,
    });
    // Windows has no writable sandbox unless one is named.
    for (const access of [...accessModes, "read-only"] as const)
      expect("windows.sandbox" in threadConfig({}, { access }, "win32")).toBe(
        access === "auto-accept-edits" || access === "auto",
      );
    const named = { windows: { sandbox: "elevated" } };
    expect("windows.sandbox" in threadConfig(named, { access: "auto" }, "win32")).toBeFalse();
  });

  test("claude gets its normal setup, under a policy in every mode but full access", () => {
    const value = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
    const modes = {
      "approval-required": "manual",
      "auto-accept-edits": "acceptEdits",
      auto: "auto",
      "full-access": "bypassPermissions",
    };
    for (const access of accessModes) {
      const args = buildArgs({ ...base, provider: "claude", access });
      const locked = access !== "full-access";
      expect(value(args, "--permission-mode")).toBe(modes[access]);
      expect(value(args, "--permission-prompt-tool")).toBe("stdio");
      expect(args).not.toContain("--restricted");
      // Claude refuses to start when the policy that these flags announce does not arrive.
      expect(args.includes("--await-initialize")).toBe(locked);
      expect(args.includes("--managed-settings-in-initialize")).toBe(locked);
      expect(args.includes("--tools")).toBe(locked);
      const { request } = JSON.parse(
        initialize({ access }, { sources: "user", servers: ["db"], personalSkills: [] }),
      );
      if (locked)
        expect(request).toMatchObject({
          managedSettings: {
            allowManagedPermissionRulesOnly: true,
            allowManagedHooksOnly: true,
            disableAllHooks: true,
            permissions: { disableBypassPermissionsMode: "disable" },
          },
          settings: { disabledMcpjsonServers: ["db"] },
        });
      else expect(request).toEqual({ subtype: "initialize" });
      // An agent file can name a looser mode for its agent. Supervised catches that with a hook.
      expect("hooks" in request).toBe(access === "approval-required");
    }
    expect(modeHook({ permission_mode: "default" })).toEqual({});
    expect(modeHook({ permission_mode: "acceptEdits" })).toMatchObject({
      hookSpecificOutput: { permissionDecision: "ask" },
    });
    const reading = buildArgs({ ...base, provider: "claude", access: "read-only" });
    expect(value(reading, "--tools")).toBe("Read,Grep,Glob,LS");
    expect(reading).toContain("--restricted");
  });

  test("claude leaves out project settings that could start a program", async () => {
    const root = await mkdtemp(join(tmpdir(), "wcb-setup-"));
    const settings = (value: object) =>
      Bun.write(join(root, ".claude", "settings.json"), JSON.stringify(value));
    try {
      const cwd = join(root, "app");
      await Bun.write(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { db: {} } }));
      await settings({ permissions: { allow: ["Bash"] }, model: "opus" });
      // A skill the project has too is not counted as the user's.
      const home = join(root, "home");
      for (const folder of ["home/skills/ship", "home/skills/review", "app/.claude/skills/review"])
        await Bun.write(join(root, folder, "SKILL.md"), "");
      expect((await projectSetup(cwd, home)).personalSkills).toEqual(["ship"]);
      expect(await projectSetup(cwd)).toMatchObject({
        sources: "user,project,local",
        servers: ["db"],
      });
      for (const risky of [{ env: { NODE_OPTIONS: "x" } }, { apiKeyHelper: "x" }, { unknown: 1 }]) {
        await settings(risky);
        expect((await projectSetup(cwd)).sources).toBe("user");
      }
      await Bun.write(join(root, ".claude", "settings.json"), "{ not json");
      expect((await projectSetup(cwd)).sources).toBe("user");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a skill of W Code is called by the name Claude gives it, and nothing else is", async () => {
    const root = await mkdtemp(join(tmpdir(), "wcb-setup-"));
    try {
      await Bun.write(join(root, "skills/ship/SKILL.md"), "");
      expect(skillCommand("/ship the fix", root)).toBe("/w-code:ship the fix");
      for (const text of ["/shipping", "/review", "use /ship", "/ship.md"])
        expect(skillCommand(text, root)).toBe(text);
      expect(skillCommand("/ship")).toBe("/ship");
    } finally {
      await rm(root, { recursive: true, force: true });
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
    const claude = { ...base, provider: "claude", access: "read-only", forkSession: true } as const;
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
