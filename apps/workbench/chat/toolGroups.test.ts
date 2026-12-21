import { expect, test } from "bun:test";
import type { ToolStep } from "../../../packages/agents";
import { groupSteps, summarizeTools } from "./toolGroups";
import { liveActivity } from "./work";

const command: ToolStep = { id: "cmd", name: "Command", detail: "bun test", status: "completed" };
const read: ToolStep = { id: "read", name: "Read", detail: "search.ts", status: "completed" };
const prep: ToolStep = {
  id: "workspace-preparation:123",
  name: "Preparing workspace",
  status: "completed",
};
const failure: ToolStep = { ...command, id: "failure", status: "failed", exitCode: 1 };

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
