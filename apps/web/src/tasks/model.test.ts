import { expect, test } from "bun:test";
import { defaults } from "@w-code/preferences";
import { tasksUnavailable, type StepRun, type TaskRun, type TaskSettings } from "@w-code/tasks";
import {
  choicesOf,
  dateTimeLocal,
  localInstant,
  zoneLabel,
  daysIn,
  draftOf,
  followTasks,
  newDraft,
  needsYou,
  nextStep,
  relativeLabel,
  runLabel,
  timeLabel,
  scheduleLabel,
  scheduleOf,
  settingsOf,
  taskDefaults,
} from "./model";

const at = (iso: string) => Date.parse(iso);
const now = at("2026-07-01T08:00:00Z");
const start = { project: "/orbit", provider: "claude", model: "", access: "approval-required" } as const;
const task = (schedule: TaskSettings["schedule"]): TaskSettings => ({
  ...start,
  name: "Morning review",
  prompt: "Review the open pull requests.",
  enabled: true,
  schedule,
});

test("the task editor preserves a one-time instant and gives fixed times the host zone", () => {
  const saved = at("2026-10-25T01:15:29.234Z");
  expect(localInstant(dateTimeLocal(saved), saved)).toBe(saved);
  expect(localInstant("2026-02-31T12:30")).toBeString();
  expect(zoneLabel("Etc/UTC")).toBe("UTC");
  expect(zoneLabel("America/New_York", now)).toBe("EDT");
});
test("editing a webhook preserves the coalescing and delivery limits", () => {
  const webhook = task({
    kind: "webhook",
    perHour: 10,
    coalesceKey: "{{body.id}}",
    coalesceWindowSeconds: 90,
    maxDeliveryAgeMinutes: 15,
  });
  const draft = draftOf(webhook, now, "UTC");
  expect(settingsOf(draft, "UTC")).toEqual(webhook);
  expect(scheduleOf({ ...draft, coalesceWindowSeconds: "9" }, "UTC")).toBeString();
  expect(scheduleOf({ ...draft, maxDeliveryAgeMinutes: "1.2" }, "UTC")).toBeString();
  expect(scheduleOf({ ...draft, kind: "interval", every: "1.5", unit: "minutes" }, "UTC")).toEqual({
    kind: "interval",
    minutes: 1.5,
  });
});
test("a new task starts with its project's permission mode and model", () => {
  const preferences = {
    ...defaults,
    defaultAccess: "auto-accept-edits",
    claudeModel: "claude-test-1",
  } as const;
  const last = { provider: "claude", account: "w1" } as const;
  expect(taskDefaults("/orbit", preferences, last)).toEqual({
    account: "w1",
    project: "/orbit",
    provider: "claude",
    model: "claude-test-1",
    access: "auto-accept-edits",
  });
  expect(taskDefaults("/orbit", { ...preferences, defaultProvider: "codex" }, last)).toMatchObject({
    provider: "codex",
    account: undefined,
    model: "",
  });
  // The first suggestion is tomorrow at nine, on weekdays once the kind is weekly.
  expect(newDraft(start, now, "UTC")).toMatchObject({
    kind: "daily",
    time: { hour: 9, minute: 0 },
    date: { year: 2026, month: 7, day: 2 },
    enabled: true,
  });
});

test("every schedule survives the dialog", () => {
  const schedules: TaskSettings["schedule"][] = [
    { kind: "daily", time: { hour: 7, minute: 45 } },
    { kind: "weekly", time: { hour: 18, minute: 5 }, days: [0, 6] },
    { kind: "interval", minutes: 45 },
    { kind: "interval", minutes: 180 },
    { kind: "once", at: at("2026-11-01T15:30:00Z") },
    { kind: "webhook", perHour: 5 },
    { kind: "issues", perHour: 3 },
    { kind: "pulls", perHour: 3, filters: [{ path: "body.author", op: "in", values: ["kim"] }] },
    {
      ...{ kind: "webhook", perHour: 60, duplicateKey: "{{headers.x-github-delivery}}" },
      filters: [
        { path: "body.action", op: "in", values: ["opened", "reopened"] },
        { path: "body.ref", op: "startsWith", value: "refs/heads/" },
        { path: "body.issue", op: "exists" },
      ],
      signature: { header: "x-hub-signature-256", encoding: "hex", prefix: "sha256=" },
    },
  ];
  for (const schedule of schedules)
    expect(settingsOf(draftOf(task(schedule), now, "America/New_York"), "America/New_York")).toEqual(
      task(schedule),
    );
  expect(draftOf(task({ kind: "interval", minutes: 180 }), now, "UTC")).toMatchObject({
    every: "3",
    unit: "hours",
  });
});

test("a task keeps its worktree, fresh sessions and gate script in the dialog", () => {
  const saved: TaskSettings = {
    ...task({ kind: "interval", minutes: 5 }),
    thread: null,
    fresh: true,
    start: { kind: "worktree", base: "main" },
    gate: "git diff --quiet",
  };
  const draft = draftOf(saved, now, "UTC");
  expect(settingsOf(draft, "UTC")).toMatchObject(saved);
  // Only the clock asks a gate script.
  expect(settingsOf({ ...draft, kind: "webhook" }, "UTC")).not.toHaveProperty("gate");
});

test("a one-off is the wall-clock time in the scheduler's time zone", () => {
  const draft = { ...newDraft(start, now, "UTC"), kind: "once" as const };
  const day = { ...draft, date: { year: 2026, month: 3, day: 8 }, time: { hour: 9, minute: 30 } };
  expect(scheduleOf(day, "America/New_York")).toEqual({ kind: "once", at: at("2026-03-08T13:30:00Z") });
  expect(scheduleOf(day, "Asia/Tokyo")).toEqual({ kind: "once", at: at("2026-03-08T00:30:00Z") });
});

test("a draft says what is missing before it is saved", () => {
  const draft = { ...newDraft(start, now, "UTC"), name: "Review", prompt: "Review." };
  expect(settingsOf({ ...draft, name: " " }, "UTC")).toBe("Enter a name.");
  expect(settingsOf({ ...draft, prompt: "" }, "UTC")).toBe("Enter a prompt.");
  expect(settingsOf({ ...draft, project: "" }, "UTC")).toBe("Choose a project.");
  expect(settingsOf({ ...draft, kind: "weekly", days: [] }, "UTC")).toBe("Choose at least one day.");
  for (const every of ["", "0", "1.5", "-2", "abc"])
    expect(settingsOf({ ...draft, kind: "interval", every }, "UTC")).toBe(
      "Enter a whole number of hours, 1 or more.",
    );
  expect(settingsOf({ ...draft, kind: "interval", every: "15", unit: "minutes" }, "UTC")).toMatchObject({
    schedule: { kind: "interval", minutes: 15 },
  });
  const webhook = { ...draft, kind: "webhook" as const };
  for (const perHour of ["", "0", "61", "2.5"])
    expect(settingsOf({ ...webhook, perHour }, "UTC")).toBe(
      "Enter how many runs an hour are allowed, 1 to 60.",
    );
  const filter = { path: "body.action", op: "in" as const, value: "opened" };
  for (const half of [{ value: " , " }, { path: "" }, { path: "action" }])
    expect(settingsOf({ ...webhook, filters: [filter, { ...filter, ...half }] }, "UTC")).toBe(
      "Enter a path such as body.action and a value for filter 2.",
    );
  expect(settingsOf({ ...webhook, duplicateKey: "delivery" }, "UTC")).toStartWith("Enter a duplicate");
  const signature = { header: " ", encoding: "hex" as const, prefix: "" };
  expect(settingsOf({ ...webhook, signature }, "UTC")).toBe("Enter the header that has the signature.");
});

test("a workflow keeps its steps in the dialog, and each needs a prompt", () => {
  const second = nextStep(start);
  expect(second).toEqual({
    ...{ provider: "claude", model: "", access: "approval-required" },
    prompt: "Continue from this result:\n{{previous}}",
  });
  const workflow = { ...task({ kind: "manual" }), steps: [second, { ...second, prompt: "Fix it." }] };
  const draft = draftOf(workflow, now, "UTC");
  expect(settingsOf(draft, "UTC")).toEqual(workflow);
  expect(settingsOf({ ...draft, steps: [second, { ...second, prompt: " " }] }, "UTC")).toBe(
    "Enter a prompt for step 3.",
  );
  const question = { ask: "Go on?", choices: ["Yes", "No"], together: true as const };
  const asking = draftOf({ ...workflow, steps: [second, question] }, now, "UTC");
  expect(settingsOf(asking, "UTC")).toEqual({ ...workflow, steps: [second, question] });
  expect(settingsOf({ ...asking, steps: [{ ...question, ask: " " }] }, "UTC")).toBe(
    "Enter a question for step 2.",
  );
  const typed = { ...question, choices: choicesOf("Yes, , Not yet,") };
  expect(settingsOf({ ...asking, steps: [typed] }, "UTC")).toMatchObject({
    steps: [{ choices: ["Yes", "Not yet"] }],
  });
});

test("only questions and runs that paused by themselves need the user", () => {
  const step = { step: 1, started: now, outcome: "asking" as const, attempt: 1 };
  const question = { ...step, question: { text: "Go on?", choices: [] } };
  const runs: TaskRun[] = [
    { id: 1, started: now, outcome: "running", steps: [question] },
    { id: 2, started: now, outcome: "paused", steps: [question], reason: "Step 1 waits." },
    { id: 3, started: now, outcome: "paused", steps: [], reason: "Step 1: Overloaded" },
    { id: 4, started: now, outcome: "paused", steps: [] },
    { id: 5, started: now, outcome: "completed", steps: [] },
  ];
  const listed = { ...task({ kind: "manual" }), id: "a", next: null, runs };
  const waiting = needsYou([listed]).map(({ run, asking }) => [run.id, asking.length]);
  expect(waiting).toEqual([
    [1, 1],
    [2, 1],
    [3, 0],
  ]);
});

test("a failed call is made again and loses no run; only a host without tasks ends the listening", async () => {
  const answers = [1, Error("Failed to fetch"), 3, Error(tasksUnavailable), 9];
  const asked: number[] = [];
  const got: number[] = [];
  let pauses = 0;
  await followTasks(
    async (seen) => {
      asked.push(seen);
      const answer = answers.shift()!;
      if (answer instanceof Error) throw answer;
      return { version: answer, threads: [], activeTurns: [], continued: [] };
    },
    (events) => got.push(events.version),
    async () => void pauses++,
    () => true,
  );
  // The call after the failure asks from the same version, so what happened meanwhile arrives.
  expect(asked).toEqual([0, 1, 1, 3]);
  expect(got).toEqual([1, 3]);
  expect(pauses).toBe(1);

  // A window that closed asks no more, also not after a failure.
  let live = true;
  const failing = async () => {
    asked.push(-1);
    live = false;
    throw Error("Failed to fetch");
  };
  await followTasks(
    failing,
    () => got.push(-1),
    async () => void pauses++,
    () => live,
  );
  expect(asked.at(-1)).toBe(-1);
  expect(got).toEqual([1, 3]);
});

test("schedules, times and runs read in plain words", () => {
  const nine = { hour: 9, minute: 0 };
  const label = (schedule: TaskSettings["schedule"]) => scheduleLabel(schedule, "UTC", "24-hour");
  const time = timeLabel(nine, "24-hour");
  expect(time).toMatch(/^0?9:00$/);
  expect(label({ kind: "daily", time: nine })).toBe("Daily at " + time);
  expect(label({ kind: "weekly", time: nine, days: [1, 2, 3, 4, 5] })).toBe("Weekdays at " + time);
  expect(label({ kind: "weekly", time: nine, days: [1, 3] })).toBe("Mon, Wed at " + time);
  expect(label({ kind: "weekly", time: nine, days: [0, 1, 2, 3, 4, 5, 6] })).toBe("Daily at " + time);
  expect(label({ kind: "interval", minutes: 1 })).toBe("Every minute");
  expect(label({ kind: "interval", minutes: 90 })).toBe("Every 90 minutes");
  expect(label({ kind: "interval", minutes: 120 })).toBe("Every 2 hours");
  expect(label({ kind: "once", at: at("2026-07-04T15:30:00Z") })).toBe("Once, Sat, Jul 4, 15:30");

  expect(relativeLabel(now + 30000, now)).toBe("in under a minute");
  expect(relativeLabel(now + 25 * 60000, now)).toBe("in 25 min");
  expect(relativeLabel(now + 3 * 3600000, now)).toBe("in 3 h");
  expect(relativeLabel(now + 3 * 86400000, now)).toBe("in 3 d");
  expect(relativeLabel(now - 20000, now)).toBe("just now");
  expect(relativeLabel(now - 5 * 60000, now)).toBe("5 min ago");

  expect(runLabel({ id: 1, started: now, outcome: "completed", thread: "a" })).toBe("Completed");
  expect(runLabel({ id: 2, started: now, outcome: "skipped", reason: "The project is archived." })).toBe(
    "Skipped: The project is archived.",
  );
  const running = { started: now, outcome: "running", thread: "a" } as const;
  expect(runLabel({ id: 3, ...running })).toBe("Running");
  const flow = { id: 4, started: now, outcome: "running" as const };
  const steps: StepRun[] = [1, 2].map((step) => ({ ...running, step, attempt: 1 }));
  expect(runLabel({ ...flow, steps })).toBe("Running step 1, 2");
  steps[0] = { ...steps[0], outcome: "completed" };
  expect(runLabel({ ...flow, steps })).toBe("Running step 2");
  expect(runLabel({ ...flow, steps, pausing: true })).toBe("Running step 2, then pausing");
  const again = { ...steps[1], outcome: "retrying" as const, reason: "Overloaded", again: now };
  expect(runLabel({ ...flow, steps: [steps[0], again] })).toBe("Waiting to try step 2 again");
  expect(runLabel(again)).toBe("Failed: Overloaded");
  expect(label({ kind: "manual" })).toBe("By hand");
  expect(daysIn({ year: 2028, month: 2 })).toBe(29);
});
