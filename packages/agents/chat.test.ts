import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentWith, buildArgs, type RunInput, type AgentEvent } from "./index";
import { createReplies } from "../host/agentReplies";
import { permission } from "./requests";
import { prepareInput } from "./media";
import { codexStep } from "./activity";
import { catalogEntries } from "./catalog";

const base: RunInput = {
  provider: "claude",
  access: "read-only",
  signal: new AbortController().signal,
  cwd: import.meta.dir,
  prompt: "test",
};
const fake = (mode: string) => [
  process.execPath,
  join(import.meta.dir, "fixtures", "fake-cli.ts"),
  "claude",
  mode,
];
// Whether the user is asked before an edit and before a command. The fake CLI decides
// from its flags as Claude does, but has no reviewer, so Auto leaves both open. A read-only
// turn is asked nothing and both are refused.
const asks: Record<RunInput["access"], [edit: boolean, command: boolean]> = {
  "read-only": [false, false],
  "approval-required": [true, true],
  "auto-accept-edits": [false, true],
  auto: [true, true],
  "full-access": [false, false],
};
for (const access of Object.keys(asks) as RunInput["access"][]) {
  test("Claude asks before edits and commands as " + access + " says", async () => {
    for (const [i, mode] of ["requests", "command"].entries()) {
      const events: AgentEvent[] = [];
      const channel = createReplies(base.signal, (event) => {
        events.push(event);
        if (event.type === "approval") channel.respond(event.value.id, { allow: true });
      });
      await runAgentWith({ ...base, access, ask: channel.ask }, (e) => events.push(e), fake(mode));
      const approvals = events.flatMap((e) => (e.type === "approval" ? [e.value] : []));
      expect(approvals.length).toBe(Number(asks[access][i]));
      expect(events.some((e) => e.type === "resolved")).toBe(asks[access][i]);
      // The Approve card shows a command as its text and an edit as its arguments.
      if (approvals.length && mode === "command")
        expect(approvals[0]).toMatchObject({ name: "Command", detail: "bun test" });
      if (approvals.length && mode === "requests") expect(approvals[0].name).toBe("Edit");
      const tool = events.filter((e) => e.type === "tool").at(-1);
      expect(tool?.value.status).toBe(access === "read-only" ? "failed" : "completed");
      expect(
        events
          .filter((e) => e.type === "text")
          .map((e) => e.value)
          .join(""),
      ).toBe("First second");
      expect(events).toContainEqual({ type: "usage", value: { input: 16, output: 22 } });
    }
  });
}
test("a declined Claude command fails and the turn continues", async () => {
  const events: AgentEvent[] = [];
  const channel = createReplies(base.signal, (event) => {
    events.push(event);
    if (event.type === "approval") channel.respond(event.value.id, { allow: false });
  });
  const input = { ...base, access: "approval-required" as const, ask: channel.ask };
  await runAgentWith(input, (e) => events.push(e), fake("command"));
  expect(events.filter((e) => e.type === "tool").at(-1)?.value.status).toBe("failed");
  expect(events.at(-1)).toEqual({ type: "status", value: "done" });
});
test("Claude input answers are scoped to the question, and requests outside the mode stay denied", async () => {
  const questions = [{ question: "Which files?" }];
  const input = {
    ...base,
    access: "full-access" as const,
    ask: async () => ({ allow: true, answers: { "Which files?": "Sources", unexpected: "ignored" } }),
  };
  const request = {
    request_id: "a",
    request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions } },
  };
  expect(await permission(request, input)).toMatchObject({
    behavior: "allow",
    updatedInput: { questions, answers: { "Which files?": "Sources" } },
  });
  const unsafe = {
    ...request,
    request: { ...request.request, tool_name: "Edit", input: { file_path: "../outside" } },
  };
  expect((await permission(unsafe, input)).behavior).toBe("deny");
  // A command without text, a tool the app never enables, and anything in a read-only turn.
  const tool = (tool_name: string, args: Record<string, unknown>) => ({
    ...request,
    request: { ...request.request, tool_name, input: args },
  });
  expect((await permission(tool("Bash", { questions }), input)).behavior).toBe("deny");
  expect((await permission(tool("WebFetch", { url: "https://example.com" }), input)).behavior).toBe(
    "deny",
  );
  expect((await permission(tool("Bash", { command: "ls" }), input)).behavior).toBe("allow");
  const reading = { ...input, access: "read-only" as const };
  expect((await permission(tool("Bash", { command: "ls" }), reading)).behavior).toBe("deny");
  expect((await permission(tool("Edit", { file_path: "a.ts" }), reading)).behavior).toBe("deny");
});
test("Claude passes valid question metadata and only returns named string answers", async () => {
  const questions = [
    {
      header: "Fields",
      question: "Search which fields?",
      multiSelect: true,
      options: [
        { label: "Names", description: "Match project names" },
        { label: "Tags", description: "Match project tags" },
      ],
    },
  ];
  const frame = {
    request_id: "fields",
    request: {
      subtype: "can_use_tool",
      tool_name: "AskUserQuestion",
      tool_use_id: "tool-1",
      input: { questions },
    },
  };
  const result = await permission(frame, {
    ...base,
    ask: async (request) => {
      expect(request.questions).toEqual(questions);
      return { allow: true, answers: { "Search which fields?": "Names, Tags", unrelated: "ignored" } };
    },
  });
  expect(result).toEqual({
    behavior: "allow",
    toolUseID: "tool-1",
    updatedInput: { questions, answers: { "Search which fields?": "Names, Tags" } },
  });
  for (const reply of [{ allow: false }, { allow: true, answers: { "Search which fields?": "  " } }]) {
    expect((await permission(frame, { ...base, ask: async () => reply })).behavior).toBe("deny");
  }
});
test("malformed Claude question metadata is denied before prompting", async () => {
  for (const invalid of [
    { header: 1 },
    { header: null },
    { multiSelect: "false" },
    { options: [{ label: "Names", description: 42 }] },
    { options: [{ label: "  " }] },
  ]) {
    const questions = [{ question: "Which files?", ...invalid }];
    const frame = {
      request_id: "malformed",
      request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions } },
    };
    const result = await permission(frame, {
      ...base,
      ask: async () => {
        throw Error("Unexpected prompt");
      },
    });
    expect(result.behavior).toBe("deny");
  }
});
test("request channels reject duplicate, cross-run and stale answers and cancel outstanding questions", async () => {
  const controller = new AbortController();
  const a = createReplies(controller.signal, () => {});
  const b = createReplies(controller.signal, () => {});
  const request = { id: "r", name: "Write", detail: "file" };
  const value = a.ask(request);
  expect(b.respond("r", { allow: true })).toBeFalse();
  expect(await a.ask(request)).toEqual({ allow: false });
  controller.abort();
  expect(await value).toEqual({ allow: false });
  expect(a.respond("r", { allow: true })).toBeFalse();
});
test("Codex reports completed changes and failed commands without exposing reasoning", () => {
  expect(codexStep({ type: "reasoning", id: "1", text: "private" }, true)).toBeUndefined();
  expect(
    codexStep({ type: "command_execution", id: "2", command: "bun test", exit_code: 1 }, true)?.status,
  ).toBe("failed");
  const changes = [{ path: "a.ts", kind: "update" }];
  expect(codexStep({ type: "file_change", id: "3", changes }, false)?.changes).toBeUndefined();
  expect(codexStep({ type: "file_change", id: "3", changes }, true)?.changes).toEqual(changes);
});
test("Codex preserves reported command exit codes without inferring one from a failure", () => {
  const command = { type: "command_execution", id: "run", command: "bun test" };
  for (const exit_code of [0, 1, 127, -1]) {
    const step = codexStep({ ...command, exit_code }, true);
    expect(step?.exitCode).toBe(exit_code);
    expect(step?.status).toBe(exit_code ? "failed" : "completed");
  }
  for (const exit_code of [null, undefined, "1", false, 1.5, Infinity, NaN]) {
    const step = codexStep(
      { ...command, exit_code, status: "failed", aggregated_output: "Exit 1" },
      true,
    );
    expect(step?.exitCode).toBeUndefined();
    expect(step?.status).toBe("failed");
  }
  expect(codexStep({ ...command, type: "file_change", exit_code: 1 }, true)?.exitCode).toBeUndefined();
});
test("image transport uses Claude stdin and private, cleaned Codex temp files", async () => {
  const images = ["data:image/png;base64,SGk="];
  const args = buildArgs(base);
  const result = await prepareInput({ ...base, images }, "claude", args);
  expect(JSON.parse(result.prompt).message.content[0].source.data).toBe("SGk=");
  const codex = { ...base, provider: "codex" as const, sessionId: "session", images };
  const argv = buildArgs(codex);
  const media = await prepareInput(codex, "codex", argv);
  const file = argv[argv.indexOf("--image") + 1];
  try {
    expect(await Bun.file(file).text()).toBe("Hi");
    expect(argv.slice(-2)).toEqual(["session", "-"]);
  } finally {
    await media.clean?.();
  }
  expect(await Bun.file(file).exists()).toBeFalse();
  await expect(prepareInput({ ...codex, images: ["file:///private"] }, "codex", [])).rejects.toThrow(
    "Invalid image",
  );
  await expect(prepareInput(codex, "codex.cmd", [])).rejects.toThrow("native");
});
test("images on disk go to Codex by path and to Claude as far as a request takes them", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wcb-test-"));
  try {
    const image = async (name: string, start: string, size: number) => {
      const path = join(dir, name);
      await writeFile(path, Buffer.concat([Buffer.from(start, "latin1"), Buffer.alloc(size)]));
      return path;
    };
    // The name of the first one lies about its type, and only one of the large ones fits.
    const images = [
      await image("a.png", "\xff\xd8\xff", 100),
      await image("large.png", "\x89PNG", 15e6),
      await image("larger.png", "\x89PNG", 15e6),
      await image("not-an-image.png", "hello", 10),
      await image("c.gif", "GIF89a", 100),
    ];
    const claude = await prepareInput({ ...base, images }, "claude", buildArgs(base));
    const { content } = JSON.parse(claude.prompt).message;
    expect(content.map((part: any) => part.source?.media_type)).toEqual([
      "image/jpeg",
      "image/png",
      "image/gif",
      undefined,
    ]);
    const codex = { ...base, provider: "codex" as const, images };
    const argv = buildArgs(codex);
    expect((await prepareInput(codex, "codex", argv)).clean).toBeUndefined();
    expect(argv.filter((_, i) => argv[i - 1] === "--image").sort()).toEqual([...images].sort());
    const shim = buildArgs(codex);
    await prepareInput(codex, "codex.cmd", shim);
    expect(shim).not.toContain("--image");
    const gone = { ...base, images: [join(dir, "gone.png")] };
    await expect(prepareInput(gone, "claude", [])).rejects.toThrow("gone.png is gone");
  } finally {
    await rm(dir, { recursive: true });
  }
});
test("catalog only exposes visible model labels and validated IDs", () => {
  const items = [
    { visibility: "list", slug: "alpha", display_name: "Alpha", extra: "private" },
    { visibility: "hide", slug: "beta", display_name: "Beta" },
  ];
  expect(catalogEntries("codex", items)).toEqual([{ id: "alpha", name: "Alpha" }]);
  expect(catalogEntries("claude", [{ value: "--invalid", displayName: "Invalid" }])).toEqual([]);
});
test("catalog names Claude's default model and carries each model's reasoning levels", () => {
  const levels = ["low", "medium", "high", "xhigh", "max"];
  const claude = [
    {
      value: "default",
      resolvedModel: "claude-opus-5-6",
      displayName: "Default (recommended)",
      description: "Opus 5.6 · For complex work and everyday tasks",
      supportedEffortLevels: levels,
    },
    { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Fable 5.2" },
    {
      value: "opus",
      resolvedModel: "claude-opus-5-6",
      displayName: "Opus 5.6",
      supportedEffortLevels: levels,
    },
    {
      value: "claude-opus-5-5",
      resolvedModel: "claude-opus-5-5",
      displayName: "Opus 5.5",
      overflow: true,
      supportedEffortLevels: ["low", "--flag"],
    },
  ];
  // The default model stays first, under its own name and ID.
  expect(catalogEntries("claude", claude)).toEqual([
    { id: "claude-opus-5-6", name: "Opus 5.6", efforts: levels.map((id) => ({ id })) },
    { id: "claude-fable-5-2", name: "Fable 5.2" },
    { id: "claude-opus-5-5", name: "Opus 5.5", efforts: [{ id: "low" }], legacy: true },
  ]);
  // Without a resolved model the alias names nothing.
  expect(catalogEntries("claude", [{ value: "default", displayName: "Default (recommended)" }])).toEqual(
    [],
  );
  const codex = [
    {
      visibility: "list",
      slug: "alpha",
      display_name: "Alpha",
      default_reasoning_level: "medium",
      supported_reasoning_levels: [
        { effort: "low", description: "Fast responses" },
        { effort: "medium" },
        { effort: "ultra", description: 7 },
      ],
    },
  ];
  expect(catalogEntries("codex", codex)).toEqual([
    {
      id: "alpha",
      name: "Alpha",
      effort: "medium",
      efforts: [{ id: "low", description: "Fast responses" }, { id: "medium" }, { id: "ultra" }],
    },
  ]);
});
