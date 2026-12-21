import { expect, test } from "bun:test";
import {
  canFoldWork,
  commandFailure,
  commandText,
  completedText,
  liveDuration,
  runningCommand,
  stepDetails,
  workDuration,
} from "./work";

test("command labels use the reported program, command and exit status", () => {
  expect(runningCommand("bun test")).toBe("Running bun");
  expect(runningCommand("/usr/local/bin/rg -l query")).toBe("Running rg");
  expect(runningCommand('"C:\\Program Files\\Bun\\bun.exe" test')).toBe("Running bun.exe");
  expect(commandText('/bin/bash -lc "bun test"')).toBe("bun test");
  expect(commandText("pwsh -NoProfile -Command 'bun test'")).toBe("bun test");
  expect(commandText("sh -c 'bun test' && echo done")).toBe("sh -c 'bun test' && echo done");
  expect(commandText("echo \x1b[0m")).toBe("echo ␛[0m");
  expect(runningCommand("")).toBe("Running command");
  expect(runningCommand("KEY=secret bun test")).toBe("Running command");
  expect(commandFailure(1)).toBe("Exit 1");
  expect(commandFailure(-1)).toBe("Exit -1");
  expect(commandFailure(0)).toBe("Failed");
  expect(commandFailure()).toBe("Failed");
});

test("failures and stops keep only the latest partial answer unfolded", () => {
  const step = { id: "run", name: "Command", status: "completed" } as const;
  const answer = {
    role: "assistant" as const,
    turnId: "a",
    text: "Done",
    finishedAt: 123,
    steps: [step],
  };
  const error = { role: "error", turnId: "a", text: "Failed" } as const;
  expect(canFoldWork(answer, answer)).toBe(true);
  expect(canFoldWork(answer, error)).toBe(false);
  expect(canFoldWork(answer, { ...error, turnId: "b" })).toBe(true);
  expect(canFoldWork(answer)).toBe(true);
  const legacy = { ...answer, finishedAt: undefined };
  expect(canFoldWork(legacy)).toBe(true);
  expect(workDuration(legacy)).toBeUndefined();
  expect(canFoldWork(legacy, error)).toBe(false);
  expect(canFoldWork({ ...legacy, steps: [{ ...step, status: "running" }] })).toBe(false);
  expect(canFoldWork({ ...answer, text: "  " })).toBe(false);
  for (const status of ["running", "interrupted"] as const) {
    const stopped = { ...answer, steps: [{ ...step, status }] };
    expect(canFoldWork(stopped, stopped)).toBe(false);
    expect(canFoldWork(stopped)).toBe(true);
    expect(canFoldWork({ ...stopped, text: "" })).toBe(false);
  }
});

test("successful workspace checks stay compact without hiding failures or extra output", () => {
  const preparation = {
    id: "workspace-preparation:123",
    name: "Preparing workspace",
    status: "completed",
    output: "Workspace preparation completed.",
  } as const;
  expect(stepDetails(preparation)).toBe("");
  expect(stepDetails({ ...preparation, output: "Setup log" })).toBe("Setup log");
  expect(stepDetails({ ...preparation, status: "failed", output: undefined, detail: "Cancelled" })).toBe(
    "Cancelled",
  );
  const empty = { role: "assistant", text: "" } as const;
  expect(completedText(empty)).toBe("(empty response)");
  expect(completedText({ ...empty, steps: [preparation] })).toBe("(empty response)");
  expect(completedText({ ...empty, steps: [preparation, { ...preparation, id: "command" }] })).toBe("");
  expect(completedText({ ...empty, text: "Done", steps: [preparation] })).toBe("Done");
});

test("live duration uses whole elapsed seconds from the original start across clock jumps", () => {
  expect(liveDuration(undefined, 1000)).toBeUndefined();
  expect(liveDuration(NaN, 1000)).toBeUndefined();
  expect(liveDuration(2000, 1000)).toBe("0s");
  expect(liveDuration(1000, 1999)).toBe("0s");
  expect(liveDuration(1000, 2000)).toBe("1s");
  expect(liveDuration(1000, 60999)).toBe("59s");
  expect(liveDuration(1000, 61000)).toBe("1m");
  expect(liveDuration(1000, 3662999)).toBe("1h 1m 1s");
});

test("legacy or invalid timing cannot produce a duration", () => {
  const message = { role: "assistant", text: "Done" } as const;
  expect(workDuration(message)).toBeUndefined();
  expect(workDuration({ ...message, createdAt: 123 })).toBeUndefined();
  expect(workDuration({ ...message, finishedAt: 123 })).toBeUndefined();
  expect(workDuration({ ...message, createdAt: 123, finishedAt: 120 })).toBeUndefined();
  expect(workDuration({ ...message, createdAt: NaN, finishedAt: 120 })).toBeUndefined();
});

test("completed work uses W Code duration units and precision", () => {
  for (const [ms, label] of [
    [0, "1ms"],
    [345, "345ms"],
    [1000, "1.0s"],
    [9949, "9.9s"],
    [9950, "10s"],
    [59999, "1m"],
    [3605000, "1h 5s"],
  ] as const) {
    expect(workDuration({ role: "assistant", text: "Done", createdAt: 100, finishedAt: 100 + ms })).toBe(
      label,
    );
  }
});
