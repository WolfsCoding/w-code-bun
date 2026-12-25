import { expect, test } from "bun:test";
import { checkedEvent, checkedProblem, describeError, reportText, type Diagnostics } from ".";

const secrets = [
  "refactor the billing page",
  "sk-ant-api03-SECRET",
  "hunter2",
  "C:\\Users\\someone\\private",
  "/home/someone/private",
];

function broken() {
  // Bun starts the stack with the message, and this one looks like calls.
  const error = Error(
    secrets.join("\n") + "\n    at hunter2 (C:\\Users\\someone\\private\\hunter2.ts:1:2)\nTypeError: x",
  );
  return Object.assign(error, { path: secrets[3], code: "ENOENT" });
}

test("an error is described by its kind, code and place, never its message", () => {
  const problem = describeError(broken());
  expect(problem).toMatchObject({ name: "Error", code: "ENOENT" });
  expect(problem.at[0]).toMatch(/^broken \(index\.test\.ts:\d+:\d+\)$/);
  for (const secret of secrets) expect(JSON.stringify(problem)).not.toContain(secret);
  const named = Object.assign(Error("x"), { name: "hunter2 token", code: "sk-ant-api03-SECRET" });
  expect(describeError(named)).toEqual({ name: "Error", at: expect.any(Array) });
  expect(describeError("hunter2")).toEqual({ name: "Error", at: [] });
  // An error whose message changed after it was made has no part of the stack that is safe.
  for (const message of ["another", ""]) {
    const changed = Error("hunter2\n    at hunter2 (hunter2.ts:1:2)");
    expect(changed.stack).toContain("hunter2");
    changed.message = message;
    expect(describeError(changed).at).toEqual([]);
  }
});

test("a page's stack is read with its column, as its code is one long line", () => {
  const error = TypeError("Cannot read hunter2");
  error.stack =
    "TypeError: Cannot read hunter2\n    at a1 (http://127.0.0.1:5000/main.js:12:3456)\n    at async http://127.0.0.1:5000/main.js:9:8";
  expect(describeError(error)).toEqual({
    name: "TypeError",
    at: ["a1 (main.js:12:3456)", "<anonymous> (main.js:9:8)"],
  });
});

test("only what has the shape of an event is taken over", () => {
  expect(
    checkedProblem({
      name: "hunter2",
      code: "see hunter2",
      message: "hunter2",
      at: ["hunter2", "run (index.ts:4:5)", 5, "hunter2 (C:\\Users\\someone\\a.ts:1:1)"],
    }),
  ).toEqual({ name: "Error", at: ["run (index.ts:4:5)"] });
  expect(checkedEvent({ time: 1, event: "start", note: "hunter2" })).toEqual({
    time: 1,
    event: "start",
  });
  expect(checkedEvent({ time: 1, event: "request", method: "a hunter2" })).toBeUndefined();
  expect(checkedEvent({ time: 1, event: "turn", provider: "hunter2" })).toBeUndefined();
  expect(checkedEvent({ time: "hunter2", event: "stop" })).toBeUndefined();
});

test("the report lists the system, processes and events", () => {
  const report: Diagnostics = {
    time: Date.UTC(2026, 0, 2, 3, 4, 5),
    app: "0.1.0",
    desktop: true,
    runtime: "Bun 1.4.3",
    system: "Windows 11 Pro 10.0.26300 x64",
    cores: 8,
    memory: { total: 16 * 1024 ** 3, free: 4 * 1024 ** 3 },
    uptime: 3725,
    tools: [["Git", "2.51.0"]],
    processes: [
      { pid: 10, name: "bun.exe", depth: 0, cpu: 1.25, memory: 100 * 1024 ** 2 },
      { pid: 20, name: "codex.exe", depth: 1, cpu: 0.5, memory: 1536 },
    ].map((item) => ({ ...item, started: 1, stoppable: item.depth > 0 })),
    events: [
      {
        time: Date.UTC(2026, 0, 2, 3, 4, 0),
        event: "turn",
        provider: "claude",
        outcome: "failed",
        seconds: 125,
        problem: { name: "TypeError", code: "ENOENT", at: ["run (index.ts:4)"] },
      },
      { time: Date.UTC(2026, 0, 2, 3, 0, 0), event: "start" },
    ],
  };
  expect(reportText(report).split("\n")).toEqual([
    "W Code diagnostics, 2026-01-02 03:04:05 UTC",
    "Prompts, answers, file contents, folder names, addresses, tokens, command lines and the text of error messages are left out.",
    "",
    "W Code 0.1.0 for desktop, Bun 1.4.3",
    "Windows 11 Pro 10.0.26300 x64, 8 cores, 16.0 GB memory with 4.0 GB free",
    "Running for 1 h 2 min",
    "Git 2.51.0",
    "",
    "Processes: 2 processes, 1.8% CPU, 100 MB",
    "      10    1.3%    100 MB  bun.exe",
    "      20    0.5%    1.5 KB    codex.exe",
    "",
    "Events, newest first:",
    "2026-01-02 03:04:00  Claude Code turn failed after 2 min: TypeError ENOENT at run (index.ts:4)",
    "2026-01-02 03:00:00  W Code started",
    "",
  ]);
});
