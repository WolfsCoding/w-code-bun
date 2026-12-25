import { expect, test } from "bun:test";
import { join } from "node:path";
import { everyEdit, thisCommand } from "./grants";
import type { RunInput } from "./provider";
import { permission, type AgentRequest } from "./requests";

const cwd = import.meta.dir;
const all = "every change to files in this folder, except hidden ones";

test("edits are allowed for a session only in Supervised, and only for plain files of the folder", () => {
  const covers = (...files: unknown[]) => everyEdit("approval-required", cwd, files).session;
  expect(covers("a.ts", join(cwd, "fixtures/new.ts"))).toBe(all);
  for (const file of [
    ...["../host/index.ts", ".env", ".claude/settings.json", "fixtures/.hidden/a.ts", ".git/config"],
    ...["CLAUDE~1/settings.json", "a.ts:stream", join(cwd, ".."), cwd, "", undefined],
  ]) {
    expect(covers(file)).toBeUndefined();
    expect(covers("a.ts", file)).toBeUndefined();
  }
  expect(covers()).toBeUndefined();
  for (const access of ["auto-accept-edits", "auto", "full-access"] as const)
    expect(everyEdit(access, cwd, ["a.ts"])).toEqual({});
});

test("a command is the same only with everything that decides what it does", () => {
  const { grant } = thisCommand({ command: "bun test", cwd: "/a", env: undefined });
  expect(thisCommand({ cwd: "/a", command: "bun test", env: null }).grant).toBe(grant!);
  expect(thisCommand({ cwd: "/b", command: "bun test" }).grant).not.toBe(grant);
  expect(thisCommand({ cwd: "/a", command: "bun test", extra: true }).grant).not.toBe(grant);
});

async function asked(tool_name: string, input: Record<string, unknown>) {
  const requests: AgentRequest[] = [];
  const run: RunInput = {
    ...{ provider: "claude", access: "approval-required", prompt: "", cwd },
    signal: new AbortController().signal,
    ask: async (request) => {
      requests.push(request);
      return { allow: false };
    },
  };
  await permission({ request_id: "a", request: { subtype: "can_use_tool", tool_name, input } }, run);
  return requests[0];
}

test("what a lasting approval of a Claude tool covers", async () => {
  const command = await asked("Bash", { command: "bun test", description: "Run it", timeout: 5 });
  expect(command.session).toBe("this exact command");
  const same = async (name: string, args: object) =>
    (await asked(name, { command: "bun test", ...args })).grant === command.grant;
  expect(await same("Bash", { description: "Run the tests again" })).toBeTrue();
  expect(await same("Bash", { command: "bun test --watch" })).toBeFalse();
  expect(await same("Bash", { run_in_background: true })).toBeFalse();
  expect(await same("PowerShell", {})).toBeFalse();

  expect((await asked("Edit", { file_path: "a.ts" })).session).toBe(all);
  // The file that is written decides, whatever else the call names.
  const hidden = { file_path: ".env", notebook_path: "a.ts" };
  expect((await asked("Write", hidden)).session).toBeUndefined();
  expect(
    (await asked("NotebookEdit", { ...hidden, notebook_path: ".a.ipynb" })).session,
  ).toBeUndefined();

  const page = await asked("WebFetch", { url: "https://bun.sh/docs", prompt: "x" });
  expect(page.session).toBe("every page on bun.sh");
  expect((await asked("WebFetch", { url: "https://bun.sh/blog" })).grant).toBe(page.grant!);
  expect((await asked("WebFetch", { url: "https://bun.sh@evil.example" })).grant).not.toBe(page.grant);

  expect((await asked("mcp__notes__add", { text: "a" })).session).toBe("every use of add from notes");
  expect((await asked("Read", { file_path: "/x" })).session).toBe("this exact request");
  const question = { questions: [{ question: "Which?" }] };
  expect((await asked("AskUserQuestion", question)).grant).toBeUndefined();
});
