import { expect, test } from "bun:test";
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
const fake = [process.execPath, join(import.meta.dir, "fixtures", "fake-cli.ts"), "claude", "requests"];
for (const access of ["read-only", "workspace-write"] as const) {
  test("Claude requests are scoped to " + access, async () => {
    const events: AgentEvent[] = [];
    const channel = createReplies(base.signal, (event) => {
      events.push(event);
      if (event.type === "approval") channel.respond(event.value.id, { allow: true });
    });
    const input = { ...base, access, ask: channel.ask };
    const args = buildArgs(input);
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("Read,Grep,Glob,LS");
    expect(args).toContain("--restricted");
    expect(args).not.toContain("bypassPermissions");
    await runAgentWith(input, (e) => events.push(e), fake);
    const writable = access === "workspace-write";
    expect(events.some((e) => e.type === "approval")).toBe(writable);
    expect(events.some((e) => e.type === "resolved")).toBe(writable);
    const tool = events.filter((e) => e.type === "tool").at(-1);
    expect(tool?.value.status).toBe(writable ? "completed" : "failed");
    expect(
      events
        .filter((e) => e.type === "text")
        .map((e) => e.value)
        .join(""),
    ).toBe("First second");
    expect(events).toContainEqual({ type: "usage", value: { input: 16, output: 22 } });
  });
}
test("Claude input answers are scoped to the question and command requests stay denied", async () => {
  const questions = [{ question: "Which files?" }];
  const input = {
    ...base,
    access: "workspace-write" as const,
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
  request.request.tool_name = "Bash";
  expect((await permission(request, input)).behavior).toBe("deny");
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
test("catalog only exposes visible model labels and validated IDs", () => {
  const items = [
    { visibility: "list", slug: "alpha", display_name: "Alpha", extra: "private" },
    { visibility: "hide", slug: "beta", display_name: "Beta" },
  ];
  expect(catalogEntries("codex", items)).toEqual([{ id: "alpha", name: "Alpha" }]);
  expect(catalogEntries("claude", [{ value: "--invalid", displayName: "Invalid" }])).toEqual([]);
});
