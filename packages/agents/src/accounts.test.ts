import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  accountProblem,
  firstAccount,
  isAccountInput,
  isUntouched,
  type AccountInput,
} from "./accounts";
import { fakeProgram } from "./fixtures/program";
import { runAgentWith, type AgentEvent, type Launch, type RunInput } from ".";
import type { Provider } from "./providers";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "wcb accounts "));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

async function answer(input: Partial<RunInput> & { provider: Provider }, launch: Launch) {
  const events: AgentEvent[] = [];
  const signal = new AbortController().signal;
  await runAgentWith(
    { cwd: folder, prompt: "hi", access: "approval-required", signal, ...input },
    (event) => events.push(event),
    launch,
  );
  return events.flatMap((event) => (event.type === "text" ? [event.value] : [])).join("");
}

test("a CLI in a folder with a space gets the account's folder, variables and arguments", async () => {
  const program = await fakeProgram(join(folder, "my tools"), "claude", "claude", "account");
  const env = { CLAUDE_CONFIG_DIR: join(folder, "work"), GATEWAY: "eu", GATEWAY_KEY: "s3cret-value" };
  const args = ["--fallback-model", "sonnet"];
  const text = await answer(
    { provider: "claude" },
    { command: [program], args, env, secrets: ["s3cret-value"] },
  );
  expect(text).toContain("home " + env.CLAUDE_CONFIG_DIR);
  expect(text).toContain("gateway eu");
  expect(text).toContain("--fallback-model sonnet");
  expect(text).not.toContain("s3cret");
});

test("what W Code sets for the mode comes after the user's Codex settings", async () => {
  const program = await fakeProgram(folder, "codex", "codex", "account");
  const args = ["-c", "model_reasoning_summary=none"];
  const text = await answer({ provider: "codex" }, { command: [program], args });
  const [own, hooks] = ["model_reasoning_summary=none", "features.hooks=false"].map((part) =>
    text.indexOf(part),
  );
  expect(own).toBeGreaterThan(-1);
  expect(hooks).toBeGreaterThan(own);
});

test.if(process.platform === "win32")(
  "a script gets no argument that cmd.exe would act on",
  async () => {
    const program = await fakeProgram(folder, "claude", "claude", "account");
    const args = ["--append-system-prompt", "a & calc"];
    await expect(answer({ provider: "claude" }, { command: [program], args })).rejects.toThrow(
      "cannot take the argument",
    );
  },
);

test("a CLI that fails does not show the account's secrets", async () => {
  const program = await fakeProgram(folder, "leaky", "claude", "account-fail");
  const launch = { command: [program], env: { GATEWAY_KEY: "s3cret-value" }, secrets: ["s3cret-value"] };
  const run = answer({ provider: "claude" }, launch);
  await expect(run).rejects.toThrow("refused");
  await expect(run).rejects.not.toThrow("s3cret");
});

const input = (extra: Partial<AccountInput>): AccountInput => ({
  ...firstAccount("claude"),
  ...extra,
});
const problem = (extra: Partial<AccountInput>) => accountProblem(input(extra), [])?.field;

test("arguments and variables that could loosen a permission mode are refused", () => {
  for (const args of [
    ["--dangerously-skip-permissions"],
    ["--permission-mode=bypassPermissions"],
    ["--allowedTools", "Bash"],
    ["--settings", "x.json"],
    ["--mcp-config", "x.json"],
    ["prompt"],
  ])
    expect(problem({ args })).toBe("args");
  expect(problem({ args: ["--add-dir", "../docs"] })).toBeUndefined();
  for (const args of [
    ["-c", "features.hooks=true"],
    ["-c", 'features."hooks"=true'],
    ["-c", "features={hooks=true}"],
    ["--config=features.plugins=true"],
    ["--enable", "hooks"],
    ["--dangerously-bypass-approvals-and-sandbox"],
    ["-c"],
  ])
    expect(problem({ provider: "codex", id: "codex", args })).toBe("args");
  expect(problem({ provider: "codex", id: "codex", args: ["-c", "a.b=1"] })).toBeUndefined();
  expect(problem({ env: [{ name: "CLAUDE_CODE_MANAGED_SETTINGS_PATH", value: "x" }] })).toBe("value");
  expect(problem({ env: [{ name: "Claude_Config_Dir", value: "x" }] })).toBe("value");
  expect(problem({ env: [{ name: "ANTHROPIC_BASE_URL", value: "https://x.example" }] })).toBeUndefined();
});

test("a first account counts as untouched until something about it was set", () => {
  const first = firstAccount("kiro");
  expect(isUntouched(first)).toBeTrue();
  expect(isUntouched({ ...first, enabled: true })).toBeTrue();
  for (const patch of [{ name: "Work" }, { binary: "kiro" }, { color: "#3b82f6" }, { id: "added" }])
    expect(isUntouched({ ...first, ...patch })).toBeFalse();
});

test("the color of an account is a six-digit hex or missing", () => {
  expect(isAccountInput(firstAccount("codex"))).toBeTrue();
  expect(isAccountInput({ ...firstAccount("codex"), color: "#3B82f6" })).toBeTrue();
  for (const color of ["", "red", "#fff", "#3b82f6; background: url(x)", 5])
    expect(isAccountInput({ ...firstAccount("codex"), color })).toBeFalse();
});

test("an account needs a name of its own, full paths and secrets long enough to hide", () => {
  expect(problem({ id: undefined })).toBe("name");
  expect(accountProblem(input({ id: undefined, name: "codex" }), [firstAccount("codex")])?.field).toBe(
    "name",
  );
  expect(problem({ binary: "tools/claude" })).toBe("binary");
  expect(problem({ binary: "claude-next" })).toBeUndefined();
  expect(problem({ home: "work" })).toBe("home");
  expect(problem({ home: "~/work" })).toBeUndefined();
  expect(problem({ env: [{ name: "KEY", set: "short" }] })).toBe("value");
});
