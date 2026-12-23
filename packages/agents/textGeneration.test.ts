import { expect, test } from "bun:test";
import { join } from "node:path";
import { textModels, type TextProvider as Provider } from "../preferences";
import type { TokenUsage } from "./index";
import {
  failure,
  generateTextWith,
  readAnswer,
  readFields,
  textArgs,
  type TextRequest,
} from "./textGeneration";

const fake = (provider: Provider, mode: string) => [
  process.execPath,
  join(import.meta.dir, "fixtures", "fake-cli.ts"),
  provider,
  mode,
];
const request = (provider: Provider, patch: Partial<TextRequest<"title">> = {}) => ({
  provider,
  prompt: "Make search ignore case",
  keys: ["title"] as const,
  timeout: 20000,
  signal: new AbortController().signal,
  ...patch,
});
const files = { instructions: "/tmp/x/instructions.md", schema: "/tmp/x/schema.json" };
const settings = (args: string[]) => args.filter((_, index) => args[index - 1] === "-c");

test("a Codex call is always read-only, without its code-mode host, a session or the user's setup", () => {
  const args = textArgs({ provider: "codex", keys: ["title"] }, files);
  expect(args.slice(0, 2)).toEqual(["exec", "--json"]);
  for (const flag of ["--ephemeral", "--ignore-user-config", "--ignore-rules", "--no-subagents"])
    expect(args).toContain(flag);
  const given = settings(args);
  for (const setting of [
    "sandbox_mode=read-only",
    "approval_policy=never",
    "features.code_mode_host=false",
    "features.shell_tool=false",
    "features.unified_exec=false",
    "features.hooks=false",
    "features.plugins=false",
    "features.apps=false",
    "web_search=disabled",
    "skills.include_instructions=false",
    "include_environment_context=false",
    "model_instructions_file=" + files.instructions,
  ])
    expect(given).toContain(setting);
  // A key given twice would let the later value win.
  const keys = given.map((setting) => setting.split("=")[0]);
  expect(new Set(keys).size).toBe(keys.length);
  expect(args.slice(-3)).toEqual(["--model", textModels.codex, "-"]);
});

test("a Claude call is restricted, has no tools and keeps no session", () => {
  const args = textArgs({ provider: "claude", model: "opus", keys: ["subject", "body"] }, files);
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  for (const flag of [
    "--restricted",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--no-session-persistence",
  ])
    expect(args).toContain(flag);
  expect(after("--tools")).toBe("");
  expect(after("--permission-mode")).toBe("dontAsk");
  expect(after("--permission-prompts")).toBe("none");
  expect(after("--model")).toBe("opus");
  expect(JSON.parse(after("--json-schema"))).toMatchObject({ required: ["subject", "body"] });
  expect(() => textArgs({ provider: "claude", model: "--resume", keys: [] }, files)).toThrow();
});

test("each CLI answers from an empty folder and reports what it used", async () => {
  for (const [provider, usage] of [
    ["codex", { input: 700, output: 20 }],
    ["claude", { input: 600, output: 30, model: "claude-test-small" }],
  ] as const) {
    const counted: TokenUsage[] = [];
    // The fake answers only when it is locked down and its folder is empty.
    const answer = await generateTextWith(
      request(provider, { spent: (usage) => counted.push(usage) }),
      fake(provider, "text"),
    );
    expect(answer).toEqual({ title: '"Case-insensitive search."' });
    expect(counted).toEqual([usage]);
  }
});

test("a CLI that never answers is stopped when its time is up", async () => {
  const late = generateTextWith(request("codex", { timeout: 300 }), fake("codex", "hang"));
  expect(await late.catch((error) => error.message)).toBe("Codex took too long to answer.");
});

test("a cancelled call stops its CLI and throws the abort", async () => {
  const stop = new AbortController();
  const call = generateTextWith(request("claude", { signal: stop.signal }), fake("claude", "hang"));
  stop.abort();
  expect(await call.catch((error) => error.name)).toBe("AbortError");
  const before = generateTextWith(request("claude", { signal: stop.signal }), ["never-started"]);
  expect(await before.catch((error) => error.name)).toBe("AbortError");
});

test("a failing or missing CLI gives a short reason", async () => {
  const reason = (provider: Provider, executable: string[]) =>
    generateTextWith(request(provider), executable).catch((error: Error) => error.message);
  expect(await reason("codex", [])).toBe("Codex is not installed.");
  expect(await reason("codex", fake("codex", "crash"))).toBe("Codex: boom");
  expect(await reason("codex", fake("codex", "fail"))).toBe("Codex: rate limited");
  expect(await reason("claude", fake("claude", "fail"))).toBe("Claude Code: denied");
  expect(await reason("claude", fake("claude", "usage"))).toBe("Claude Code gave no usable answer.");
});

test("a version that rejects a setting and an account that is signed out are named as such", () => {
  const version = "This Codex version doesn't accept the settings W Code Bun uses to write text.";
  for (const detail of [
    "Error: unknown configuration field `features.code_mode_host` for -c/--config",
    "error: unexpected argument '--no-subagents' found",
    "Unknown feature flag: view_image",
  ])
    expect(failure("codex", detail)).toStartWith(version);
  expect(failure("claude", "error: unknown option '--restricted'")).toContain("Update Claude Code");
  expect(failure("claude", "Not logged in · Please run /login")).toBe("Sign in to Claude Code first.");
  expect(failure("codex", "unexpected status 401 Unauthorized")).toBe("Sign in to Codex first.");
  expect(failure("codex", "\n")).toBe("Codex did not answer.");
  expect(failure("codex", "first\n" + "x".repeat(500)).length).toBeLessThan(220);
});

test("the answer is read past notices, and a retry clears an earlier error", () => {
  const lines = (...frames: unknown[]) => frames.map((frame) => JSON.stringify(frame)).join("\n");
  const message = (text: string) => ({ type: "item.completed", item: { type: "agent_message", text } });
  const retried = lines({ type: "error", message: "stream disconnected" }, message('{"title":"Kept"}'), {
    type: "turn.completed",
    usage: {},
  });
  expect(readAnswer("codex", "noise\n" + retried)).toMatchObject({ value: '{"title":"Kept"}' });
  expect(readAnswer("codex", retried).error).toBeUndefined();
  expect(readFields('Here it is: {"title":"Kept"} done', ["title"])).toEqual({ title: "Kept" });
  expect(readFields('{"title":3}', ["title"])).toBeUndefined();
  expect(readFields("Kept", ["title"])).toBeUndefined();
  expect(readFields(undefined, ["title"])).toBeUndefined();
});
