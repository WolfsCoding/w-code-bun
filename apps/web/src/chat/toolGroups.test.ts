import { expect, test } from "bun:test";
import type { ToolStep } from "@w-code/agents";
import {
  completedSections,
  groupSteps,
  orderedWork,
  needsToolGroup,
  summarizeTools,
  toolLabel,
  updateSteps,
} from "./toolGroups";
import { liveActivity } from "./work";

const command: ToolStep = { id: "cmd", name: "Command", detail: "bun test", status: "completed" };
const read: ToolStep = { id: "read", name: "Read", detail: "search.ts", status: "completed" };
const prep: ToolStep = {
  id: "workspace-preparation:123",
  name: "Preparing workspace",
  status: "completed",
};
const failure: ToolStep = { ...command, id: "failure", status: "failed", exitCode: 1 };

test("a burst preserves first-seen tool order and replaces earlier statuses without mutating them", () => {
  const running: ToolStep = { ...command, status: "running" };
  const before = [prep, running];
  const updates = new Map([
    [read.id, read],
    [command.id, command],
    [failure.id, failure],
  ]);
  expect(updateSteps(before, updates)).toEqual([prep, command, read, failure]);
  expect(updateSteps(before, new Map([[command.id, command]]))).toEqual([prep, command]);
  expect(updateSteps(before, new Map([[read.id, read]]))).toEqual([prep, running, read]);
  expect(before).toEqual([prep, running]);
  expect(updates.size).toBe(3);
});

test("folds split around failures first seen after an answer, including a zero cutoff", () => {
  const early = { ...failure, id: "early" };
  const late = { ...failure, id: "late" };
  const steps = [prep, early, failure, read, late, command];
  expect(completedSections(steps, 2)).toEqual([
    { fold: true, items: [prep, early] },
    { fold: false, items: [failure] },
    { fold: true, items: [read] },
    { fold: false, items: [late] },
    { fold: true, items: [command] },
  ]);
  expect(completedSections([failure, late], 0)).toEqual([
    { fold: false, items: [failure] },
    { fold: false, items: [late] },
  ]);
  expect(completedSections([], 0)).toEqual([]);
  for (const cutoff of [undefined, -1, NaN, steps.length])
    expect(completedSections(steps, cutoff)).toEqual([{ fold: true, items: steps }]);
});

test("answered questions stay outside the folds and tool groups, and never look like running work", () => {
  const asked = { ...read, id: "question", name: "Question", asked: [{ question: "Which?" }] };
  // Tools after the question keep their place, so the late failure is still found.
  expect(completedSections([read, asked, command, failure], 3)).toEqual([
    { fold: true, items: [read] },
    { fold: false, items: [asked] },
    { fold: true, items: [command] },
    { fold: false, items: [failure] },
  ]);
  expect(groupSteps([read, asked, command], false)).toEqual([[read], [asked], [command]]);
  expect(liveActivity([read, asked], "Working…")).toEqual({ liveIds: new Set(), thinking: true });
});

test("a message the agent sent stands outside the fold and in place of its call", () => {
  const sent: ToolStep = {
    ...{ id: "sent", name: "send_to_user", status: "completed" },
    output: JSON.stringify({ sentMessage: "The draft." }),
  };
  expect(completedSections([read, sent, command, failure], 3)).toEqual([
    { fold: true, items: [read] },
    { fold: false, items: [sent] },
    { fold: true, items: [command] },
    { fold: false, items: [failure] },
  ]);
  expect(groupSteps([read, sent, command], false)).toEqual([
    [read],
    { stepIndex: 1, text: "The draft." },
    [command],
  ]);
  expect(liveActivity([read, sent], "Working…")).toEqual({ liveIds: new Set(), thinking: true });
});

test("work messages split batches without shifting failure boundaries or the live answer", () => {
  const progress = { stepIndex: 1, text: "Reading", commentary: true } as const;
  const earlier = { stepIndex: 1, text: "First result" };
  const answer = { stepIndex: 1, text: "Answer" };
  const m = {
    role: "assistant",
    text: answer.text,
    steps: [read, command, failure],
    workMessages: [earlier, progress],
    answerStepIndex: 1,
    answerWorkIndex: 1,
  } as const;
  const message = { ...m, steps: [...m.steps], workMessages: [...m.workMessages] };
  expect(groupSteps(orderedWork(message, true), false)).toEqual([
    [read],
    earlier,
    answer,
    progress,
    [command, failure],
  ]);
  expect(orderedWork({ ...message, answerWorkIndex: 0 }, true)).toEqual([
    read,
    answer,
    earlier,
    progress,
    command,
    failure,
  ]);
  expect(completedSections(orderedWork(message, false), 2)).toEqual([
    { fold: true, items: [read, earlier, progress, command] },
    { fold: false, items: [failure] },
  ]);
  expect(message.workMessages).toEqual([earlier, progress]);
});

test("lone live operations expand, completed reads flatten, and edits keep their file summary", () => {
  const idle = new Set<string>();
  const edit = { ...read, name: "Edit" };
  for (const step of [command, read, edit])
    expect(needsToolGroup([step], new Set([step.id]))).toBe(true);
  for (const step of [command, read, failure]) expect(needsToolGroup([step], idle)).toBe(false);
  expect(needsToolGroup([prep], new Set([prep.id]))).toBe(false);
  expect(needsToolGroup([edit], idle)).toBe(true);
  expect(summarizeTools([edit])).toEqual({ icon: "edit", text: "Changed 1 file" });
  expect(toolLabel(edit)).toEqual({ icon: "edit", verb: "Edited", detail: "search.ts" });
  expect(toolLabel(edit, true).verb).toBe("Editing");
  expect(toolLabel(read)).toEqual({ icon: "read", verb: "Read", detail: "search.ts" });
  expect(toolLabel({ ...read, name: "mcp__issues__list_open", detail: undefined })).toEqual({
    icon: "tool",
    verb: "Used",
    detail: "issues list open",
  });
  expect(toolLabel({ ...read, name: "Grep" })).toEqual({
    icon: "search",
    verb: "Searched",
    detail: "search.ts",
  });
  expect(toolLabel({ ...read, status: "failed" })).toEqual({
    icon: "read",
    verb: "Failed to read",
    detail: "search.ts",
  });
});

test("the app's own tools are told apart, however an agent names them", () => {
  for (const name of [
    "mcp__w-code__read_thread",
    "mcp_w-code_read_thread",
    "w-code__read_thread",
    "@w-code/read_thread",
  ])
    expect(toolLabel({ ...read, name, detail: undefined })).toEqual({
      icon: "app",
      verb: "Read",
      detail: "thread",
    });
  expect(
    toolLabel({ ...read, name: "mcp__w-code__read_thread", detail: undefined, status: "failed" }).verb,
  ).toBe("Failed to read");
});

test("preparation stays separate and terminal failures break unfolded groups", () => {
  const steps = [prep, command, read, failure, { ...read, id: "notes" }];
  expect(groupSteps([command], false)).toEqual([[command]]);
  expect(groupSteps(steps, false)).toEqual([[prep], steps.slice(1)]);
  expect(groupSteps(steps, true)).toEqual([[prep], [command, read], [failure], [steps[4]]]);
  expect(groupSteps([], true)).toEqual([]);
});

test("failed final tool moves Thinking into its group only while waiting for the provider", () => {
  expect(liveActivity([prep, failure], "Working…")).toEqual({
    liveIds: new Set(["failure"]),
    thinking: false,
  });
  expect(liveActivity([read, failure], "Working…")).toEqual({
    liveIds: new Set(["failure"]),
    thinking: false,
  });
  expect(liveActivity([{ ...read, status: "running" }, failure], "Working…").liveIds).toEqual(
    new Set(["read"]),
  );
  for (const busy of ["Needs approval", "Waiting for input", "Streaming…", undefined]) {
    expect(liveActivity([read, failure], busy)).toEqual({ liveIds: new Set(), thinking: false });
  }
});

test("summaries retain first-use order, distinct paths, and changes over lookups over generic tools", () => {
  const edit: ToolStep = {
    id: "edit",
    name: "Edit",
    status: "completed",
    changes: [
      { path: "a.ts", kind: "update" },
      { path: "b.ts", kind: "add" },
    ],
  };
  const repeat: ToolStep = { id: "again", name: "Write", status: "completed", detail: "a.ts" };
  expect(summarizeTools([edit, repeat])).toEqual({ icon: "edit", text: "Changed 2 files" });
  expect(summarizeTools([read, command])).toEqual({
    icon: "mixed",
    text: "Read 1 file and ran 1 command",
  });
  expect(summarizeTools([read, repeat, command]).text).toBe(
    "Changed 1 file, ran 1 command, and performed 1 other action",
  );
  expect(summarizeTools([command, failure])).toEqual({ icon: "command", text: "Ran 2 commands" });
  expect(
    summarizeTools([read, { ...read, name: "Glob" }, { ...read, name: "Search" }, command]).text,
  ).toBe("Read 1 file, ran 1 command, and performed 2 other actions");
});

test("a message sent into the turn stays outside the work fold, where it was sent", () => {
  const steer = { stepIndex: 1, text: "Use tabs", steer: true } as const;
  const message = {
    role: "assistant" as const,
    text: "Done",
    steps: [read, command],
    workMessages: [{ stepIndex: 1, text: "Reading" }, steer],
    answerStepIndex: 2,
  };
  expect(completedSections(orderedWork(message, false), 2)).toEqual([
    { fold: true, items: [read, message.workMessages[0]] },
    { fold: false, items: [steer] },
    { fold: true, items: [command] },
  ]);
  expect(completedSections([steer])).toEqual([{ fold: false, items: [steer] }]);
  expect(groupSteps([read, steer, command], false)).toEqual([[read], steer, [command]]);
});
