import { expect, test } from "bun:test";
import type { ToolStep } from "../../../packages/agents";
import { completedSections, groupSteps, needsToolGroup, summarizeTools, toolLabel } from "./toolGroups";
import { liveActivity } from "./work";

const command: ToolStep = { id: "cmd", name: "Command", detail: "bun test", status: "completed" };
const read: ToolStep = { id: "read", name: "Read", detail: "search.ts", status: "completed" };
const prep: ToolStep = {
  id: "workspace-preparation:123",
  name: "Preparing workspace",
  status: "completed",
};
const failure: ToolStep = { ...command, id: "failure", status: "failed", exitCode: 1 };

test("folds split around failures first seen after an answer, including a zero cutoff", () => {
  const early = { ...failure, id: "early" };
  const late = { ...failure, id: "late" };
  const steps = [prep, early, failure, read, late, command];
  expect(completedSections(steps, 2)).toEqual([
    { fold: true, steps: [prep, early] },
    { fold: false, steps: [failure] },
    { fold: true, steps: [read] },
    { fold: false, steps: [late] },
    { fold: true, steps: [command] },
  ]);
  expect(completedSections([failure, late], 0)).toEqual([
    { fold: false, steps: [failure] },
    { fold: false, steps: [late] },
  ]);
  expect(completedSections([], 0)).toEqual([]);
  for (const cutoff of [undefined, -1, NaN, steps.length])
    expect(completedSections(steps, cutoff)).toEqual([{ fold: true, steps }]);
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
  expect(toolLabel(read)).toEqual({ icon: "tool", verb: "Used", detail: "Read search.ts" });
  expect(toolLabel({ ...read, name: "Grep" })).toEqual({
    icon: "search",
    verb: "Searched",
    detail: "search.ts",
  });
  expect(toolLabel({ ...read, status: "failed" })).toEqual({
    icon: "failed",
    verb: "Failed",
    detail: "Read search.ts",
  });
});

test("preparation stays separate and terminal failures break unfolded groups", () => {
  const steps = [prep, command, read, failure, { ...read, id: "notes" }];
  expect(groupSteps([command], false)).toEqual([[command]]);
  expect(groupSteps(steps, false)).toEqual([[prep], steps.slice(1)]);
  expect(groupSteps(steps, true)).toEqual([[prep], [command, read], [failure], [steps[4]]]);
  expect(groupSteps([], true)).toEqual([]);
});

test("failed final tool moves Thinking into its group only while waiting for the provider", () => {
  expect(liveActivity([prep, failure], "Working…").thinking).toBe(true);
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

test("summaries retain first-use order, distinct paths, and specific actions over generic tools", () => {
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
    text: "Used 1 tool and ran 1 command",
  });
  expect(summarizeTools([read, repeat, command]).text).toBe(
    "Changed 1 file, ran 1 command, and performed 1 other action",
  );
  expect(summarizeTools([command, failure])).toEqual({ icon: "command", text: "Ran 2 commands" });
  expect(
    summarizeTools([read, { ...read, name: "Glob" }, { ...read, name: "Search" }, command]).text,
  ).toBe("Searched code 1 time, searched the web 1 time, and performed 2 other actions");
});
