import { expect, test } from "bun:test";
import { frameOf } from "@w-code/contracts/frame";
import { sentDuring } from "@w-code/contracts/sent";
import { idOf, ownRuns, threadOf, turnOf, type Item, type Run, type ThreadRecord } from "./convert";

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
const modelSelection = {
  instanceId: "claudeAgent",
  model: "claude-opus-5-6",
  options: [{ id: "effort", value: "high" }],
};
const run: Run = {
  ...{ id: "run:1", status: "completed", modelSelection },
  ...{ requestedAt: at(0), startedAt: at(1), completedAt: at(60) },
};
let made = 0;
const item = (type: string, fields: Partial<Item> = {}): Item => ({
  ...{ id: "item-" + ++made, runId: "run:1", type, status: "completed" },
  ...{ startedAt: at(made), completedAt: at(made), ...fields },
});
const context = { titleOf: () => "Managing", attach: () => ({ name: "a.png", file: "C:\\a.png" }) };

test("a run becomes a turn that keeps the order of what was said and done", () => {
  const turn = turnOf(
    run,
    [
      item("user_message", {
        text: "Like this ![a.png](t3-context://v1/image/image_1)",
        attachments: [{ id: "a", name: "a.png", mimeType: "image/png", sizeBytes: 1 }],
        senderThreadId: "other",
      }),
      item("assistant_message", { text: "Looking." }),
      item("command_execution", { input: "bun test", output: "1 fail", exitCode: 1 }),
      item("user_message", { text: "Hurry", inputIntent: "steer" }),
      item("file_change", {
        changes: [
          { path: "C:\\p\\a.ts", operation: "update" },
          { path: "C:\\p\\b.ts", operation: "add" },
        ],
        diffStr:
          "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+more\n" +
          "diff --git a/b.ts b/b.ts\n--- /dev/null\n+++ b/b.ts\n@@ -0,0 +1 @@\n+b\n",
      }),
      item("assistant_message", { text: "Done, see [the other](t3-thread://v2/env/thread:1)." }),
    ],
    context,
  )!;
  const [user, answer] = turn.messages;
  expect(user).toMatchObject({
    text: "Like this [a.png]",
    from: "Managing",
    attachments: [{ name: "a.png" }],
    ran: { provider: "claude", model: "claude-opus-5-6" },
  });
  expect(answer).toMatchObject({
    text: "Done, see the other.",
    answerStepIndex: 2,
    workMessages: [
      { stepIndex: 0, text: "Looking." },
      { stepIndex: 1, text: "Hurry", steer: true },
    ],
    finishedAt: Date.parse(at(60)),
  });
  expect(answer.steps).toMatchObject([
    { name: "Command", detail: "bun test", output: "1 fail", exitCode: 1, status: "failed" },
    {
      name: "Edit",
      changes: [
        { path: "C:\\p\\a.ts", added: 2, removed: 1 },
        { path: "C:\\p\\b.ts", added: 1, removed: 0 },
      ],
    },
  ]);
  expect(turn.patches[0].files.map(({ status, patch }) => [status, patch?.split("\n")[0]])).toEqual([
    ["M", "@@ -1 +1,2 @@"],
    ["A", "@@ -0,0 +1 @@"],
  ]);
});

test("rendered pages, sent messages and answered questions show like W Code's own", () => {
  const turn = turnOf(
    run,
    [
      item("dynamic_tool", {
        toolName: "t3-code.html_render",
        input: { html: "<b>Hi</b>", title: "Chart", height: 300 },
      }),
      item("dynamic_tool", { toolName: "mcp__t3-code__send_to_user", input: { message: "Halfway." } }),
      item("user_input_request", {
        questions: [{ id: "q", question: "Which one?" }],
        questionAnswer: { answers: { q: ["A", "B"] } },
      }),
    ],
    context,
  )!;
  const steps = turn.messages[0].steps!;
  expect(frameOf(steps[0])).toEqual({ id: turn.frames[0].id, title: "Chart", height: 300 });
  expect(turn.frames[0].html).toBe("<b>Hi</b>");
  expect(sentDuring(steps)).toEqual([{ stepIndex: 2, text: "Halfway." }]);
  expect(steps[2].asked).toEqual([{ question: "Which one?", answer: "A, B" }]);
});

test("a turn that did not finish says why", () => {
  const ends = (status: string, items: Item[] = []) =>
    turnOf({ ...run, status }, [item("user_message", { text: "Go" }), ...items], context)!.messages.at(
      -1,
    );
  expect(ends("interrupted")).toMatchObject({ role: "error", text: "Stopped", stoppedByUser: true });
  const failure = { class: "usage_limit", message: "Limit reached.", resetAt: at(90) };
  expect(ends("failed", [item("error", { status: "failed", failure })])).toMatchObject({
    ...{ role: "error", text: "Limit reached.", limit: { resetsAt: Date.parse(at(90)) } },
  });
});

test("a settled subagent keeps its place, and its session is copied before it goes on", () => {
  const record: ThreadRecord = {
    ...{ id: "thread:child", title: "Research", modelSelection, runtimeMode: "full-access" },
    lineage: { parentThreadId: "mcp:5a1d3c9e-0000-4000-8000-000000000001" },
    group: { id: "g", name: "Port" },
    ...{ createdAt: at(0), settledOverride: "settled", settledAt: at(99) },
  };
  const turns = ownRuns(record, [
    item("user_message", { runId: null, text: "Look around" }),
    item("assistant_message", { runId: null, text: "Found it." }),
  ]).map(([run, items]) => turnOf(run, items, context)!);
  const thread = threadOf(record, turns, { project: "C:\\p" }, { sessionId: "session" });
  expect(thread).toMatchObject({
    id: idOf("thread:child"),
    parent: "5a1d3c9e-0000-4000-8000-000000000001",
    agent: "delegate",
    ...{ group: { id: "g", name: "Port" }, settled: true, settledAt: Date.parse(at(99)) },
    ...{ effort: "high", sessionId: "session", forkSession: true },
  });
  expect(thread.messages.map(({ text }) => text)).toEqual(["Look around", "Found it."]);
});
