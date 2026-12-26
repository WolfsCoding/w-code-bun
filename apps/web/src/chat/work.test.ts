import { expect, test } from "bun:test";
import {
  canFoldWork,
  commandFailure,
  commandText,
  completedText,
  isUserStop,
  liveActivity,
  liveCommand,
  liveDuration,
  stepDetails,
  transcriptRows,
  workDuration,
} from "./work";

test("command labels use the reported program, command and exit status", () => {
  expect(liveCommand("bun test", true)).toBe("Running bun");
  expect(liveCommand("/usr/local/bin/rg -l query", true)).toBe("Running rg");
  expect(liveCommand('"C:\\Program Files\\Bun\\bun.exe" test', true)).toBe("Running bun.exe");
  expect(liveCommand("bun test", false)).toBe("Ran bun");
  expect(commandText('/bin/bash -lc "bun test"')).toBe("bun test");
  expect(commandText("pwsh -NoProfile -Command 'bun test'")).toBe("bun test");
  expect(commandText("sh -c 'bun test' && echo done")).toBe("sh -c 'bun test' && echo done");
  expect(commandText("echo \x1b[0m")).toBe("echo ␛[0m");
  expect(liveCommand("", true)).toBe("Running command");
  expect(liveCommand("KEY=secret bun test", true)).toBe("Running command");
  expect(commandFailure(1)).toBe("Exit 1");
  expect(commandFailure(-1)).toBe("Exit -1");
  expect(commandFailure(0)).toBe("Failed");
  expect(commandFailure()).toBe("Failed");
});

test("the last completed command stays live until the agent goes on", () => {
  const command = { id: "c", name: "Command", status: "completed", exitCode: 0 } as const;
  const pending = { id: "r", name: "Read", status: "running" } as const;
  const idle = { liveIds: new Set<string>(), thinking: true };
  const quiet = { liveIds: new Set<string>(), thinking: false };
  const working = "Working…";
  expect(liveActivity([command], working)).toEqual({ liveIds: new Set(["c"]), thinking: false });
  expect(liveActivity([pending, command], working).liveIds).toEqual(new Set(["r"]));
  expect(liveActivity([{ ...command, status: "failed", exitCode: 1 }], working)).toEqual({
    liveIds: new Set(["c"]),
    thinking: false,
  });
  expect(liveActivity([{ ...command, id: "workspace-preparation:1" }], working)).toEqual(idle);
  expect(liveActivity([command], "Thinking").liveIds).toEqual(new Set(["c"]));
  expect(liveActivity([command], "Streaming…")).toEqual(quiet);
  for (const busy of ["Needs approval", "Waiting for input", undefined]) {
    expect(liveActivity([command], busy)).toEqual(quiet);
    expect(liveActivity([pending], busy)).toEqual(quiet);
  }
});

test("a completed read remains live during the wait but host preparation does not", () => {
  const read = { id: "r", name: "Read", detail: "test.ts", status: "completed" } as const;
  const prep = {
    id: "workspace-preparation:123",
    name: "Preparing workspace",
    status: "completed",
  } as const;
  expect(liveActivity([prep], "Working…")).toEqual({ liveIds: new Set<string>(), thinking: true });
  expect(liveActivity([prep, read], "Working…")).toEqual({ liveIds: new Set(["r"]), thinking: false });
  for (const busy of ["Streaming…", "Needs approval", "Waiting for input", undefined]) {
    expect(liveActivity([prep, read], busy)).toEqual({ liveIds: new Set<string>(), thinking: false });
  }
});

test("a message ends a settled tool's live wait even when work resumes", () => {
  const read = { id: "a", name: "Read", status: "completed" } as const;
  const note = { stepIndex: 1, commentary: true, text: "Checking tags." } as const;
  const idle = { liveIds: new Set<string>(), thinking: true };
  expect(liveActivity([read, note], "Working…")).toEqual(idle);
  expect(liveActivity([read], "Working…", true)).toEqual(idle);
  expect(liveActivity([{ ...read, status: "failed" }, note], "Working…")).toEqual(idle);
  expect(liveActivity([read, note], "Streaming…").thinking).toBe(false);
  expect(liveActivity([read, note, { ...read, id: "b" }], "Working…").liveIds).toEqual(new Set(["b"]));
  expect(liveActivity([{ ...read, status: "running" }, note], "Working…").liveIds).toEqual(
    new Set(["a"]),
  );
});

test("overlapping tools settle independently and pause for user requests", () => {
  const command = { id: "test", name: "Command", status: "running" } as const;
  const read = { id: "notes", name: "Read", status: "running" } as const;
  const both = [command, read];
  for (const busy of ["Working…", "Streaming…", "Thinking"]) {
    expect(liveActivity(both, busy)).toEqual({ liveIds: new Set(["test", "notes"]), thinking: false });
    expect(liveActivity([{ ...command, status: "completed" }, read], busy).liveIds).toEqual(
      new Set(["notes"]),
    );
    expect(liveActivity([command, { ...read, status: "failed" }], busy).liveIds).toEqual(
      new Set(["test"]),
    );
  }
  for (const busy of ["Needs approval", "Waiting for input", undefined]) {
    expect(liveActivity(both, busy)).toEqual({ liveIds: new Set(), thinking: false });
  }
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
    const reply = { ...answer, steps: [{ ...step, status }] };
    expect(canFoldWork(reply, reply)).toBe(true);
    expect(canFoldWork(reply, error)).toBe(false);
    expect(canFoldWork({ ...reply, finishedAt: undefined }, reply)).toBe(false);
    expect(canFoldWork({ ...reply, text: "" })).toBe(false);
  }
});

test("only pair older partial replies with their own terminal event and retain action indices", () => {
  const prompt = { role: "user", text: "Check" } as const;
  const answer = { role: "assistant", turnId: "a", text: "Checking", finishedAt: 123 } as const;
  const stop = { role: "error", turnId: "a", text: "Stopped", stoppedByUser: true } as const;
  const latest = [prompt, answer, stop];
  const older = [...latest, prompt];
  expect(transcriptRows(latest, 0).map((r) => r.m)).toEqual(latest);
  expect(transcriptRows(older, 0).map((r) => r.index)).toEqual([0, 1, 3]);
  expect(transcriptRows(older, 1)[0]).toEqual({ m: answer, index: 1, fold: true, terminal: stop });
  expect(transcriptRows(older, 2)[0].m).toBe(stop);
  expect(transcriptRows([answer, { ...stop, turnId: "b" }, prompt], 0)).toHaveLength(3);
  expect(transcriptRows([{ ...answer, text: "" }, stop, prompt], 0)).toHaveLength(3);
  expect(isUserStop(stop)).toBe(true);
  expect(isUserStop({ ...stop, stoppedByUser: false })).toBe(false);
  expect(isUserStop({ ...stop, stoppedByUser: undefined })).toBe(true);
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
