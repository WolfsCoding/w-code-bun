import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, utimes, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { defaults } from "@w-code/preferences";
import { allowBackground, backgroundPatch, customized } from "@w-code/preferences/background";
import { validPreference } from "@w-code/preferences/valid";
import { maintenance } from "./maintenance";
import { agentFeedback } from "../agents/feedback";
import type { Caller } from "../agents/agentServer";

test("background presets, shared overrides and power gates", () => {
  expect(customized(defaults)).toEqual([]);
  const custom = { ...defaults, providerCheckSeconds: 42, pauseWhenHostLocked: false };
  const saver = { ...defaults, ...backgroundPatch("battery-saver", custom) };
  expect(saver.gitFetchSeconds).toBe(0);
  expect(saver.providerCheckSeconds).toBe(42);
  expect(allowBackground(saver, true, { locked: true }, {})).toBeTrue();
  expect(allowBackground(saver, true, {}, { onBattery: true })).toBeFalse();
  expect(allowBackground(defaults, true, { locked: true }, {})).toBeFalse();
  expect(allowBackground(defaults, true, {}, { lowPower: true })).toBeFalse();
  expect(allowBackground(defaults, false, {}, {})).toBeFalse();
  const performance = { ...custom, ...backgroundPatch("performance") };
  expect(customized(performance)).toEqual([]);
  expect(allowBackground(performance, false, { lowPower: true }, {})).toBeTrue();
  expect(allowBackground(performance, true, { locked: true }, {})).toBeFalse();
  expect(validPreference("powerIdleSeconds", 4)).toBeFalse();
  expect(validPreference("logsAfterDays", -1)).toBeFalse();
  expect(validPreference("browserArtifactsAfterDays", 3651)).toBeFalse();
  expect(validPreference("backgroundProfile", "advanced")).toBeFalse();
});

test("cleanup only removes expired recordings and this database's rotated log, and persists the report", async () => {
  using db = new Database(":memory:");
  const profile = await mkdtemp(join(tmpdir(), "w-maintenance-"));
  const browser = join(profile, "browser");
  const logs = join(profile, "logs");
  const videos = browser + "-recordings";
  const rules = { logsAfterDays: 0, browserArtifactsAfterDays: 0 };
  const options = {
    db,
    database: join(profile, "web.db"),
    browser,
    settings: () => rules,
    recording: (file: string) => file.endsWith("01.webm"),
    worktreesEnabled: () => false,
    worktrees: async () => {
      throw Error("unexpected sweep");
    },
  };
  const service = maintenance(options);
  try {
    await mkdir(logs);
    await mkdir(videos);
    const old = new Date(Date.now() - 10 * 86400000);
    for (const file of [
      join(logs, "web.jsonl.old"),
      join(logs, "web.jsonl"),
      join(logs, "other.jsonl.old"),
      join(videos, "Recording 2026-03-04 10-10-00.mp4"),
      join(videos, "Recording 2026-03-04 10-10-01.webm"),
      join(videos, "mine.webm"),
    ]) {
      await Bun.write(file, "data");
      await utimes(file, old, old);
    }
    await Bun.write(join(videos, "Recording 2026-03-04 10-10-02.webm"), "new");
    expect(await service.read(true)).toMatchObject({ enabled: false, report: null });
    rules.logsAfterDays = rules.browserArtifactsAfterDays = 8;
    const { report } = await service.read(true);
    expect(report).toMatchObject({ removed: 2, kept: 2, failed: 0, bytes: 8 });
    expect((await readdir(logs)).sort()).toEqual(["other.jsonl.old", "web.jsonl"]);
    expect((await readdir(videos)).sort()).toEqual([
      "Recording 2026-03-04 10-10-01.webm",
      "Recording 2026-03-04 10-10-02.webm",
      "mine.webm",
    ]);
    const reopened = maintenance(options);
    try {
      expect((await reopened.read()).report).toEqual(report);
    } finally {
      await reopened.close();
    }
  } finally {
    await service.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test("agent feedback honours off, requires approval on request and keeps local reports local", async () => {
  using db = new Database(":memory:");
  let mode: typeof defaults.agentFeedback = "off";
  const feedback = agentFeedback(db, () => mode, "");
  let allow = false;
  const caller: Caller = {
    thread: "thread",
    turn: "turn",
    root: "project",
    provider: "codex",
    access: "full-access",
    delegate: false,
    signal: new AbortController().signal,
    ask: async () => ({ allow }),
  };
  const run = () =>
    feedback.tool.run(
      { report: "test report", userRequested: mode === "on-request" },
      caller,
      new AbortController().signal,
    );
  expect(feedback.tool.offered!(caller)).toBeFalse();
  await expect(run()).rejects.toThrow("off");
  mode = "on-request";
  await run();
  expect(feedback.list()).toHaveLength(0);
  allow = true;
  await run();
  allow = false;
  mode = "auto";
  await run();
  expect(feedback.list().map((r) => r.report)).toEqual(["test report", "test report"]);
});

test("manual runs share the worktree sweep and automatic results replace the last report", async () => {
  using db = new Database(":memory:");
  let runs = 0;
  const service = maintenance({
    db,
    database: "web.db",
    settings: () => defaults,
    recording: () => false,
    worktreesEnabled: () => true,
    worktrees: async () => {
      runs++;
      return {
        time: Date.now(),
        removed: [],
        kept: [{ root: "keep", branch: "main", reason: "Has edits" }],
      };
    },
  });
  const result = await Promise.all([service.read(true), service.read(true)]);
  expect(runs).toBe(1);
  expect(result[0].report).toMatchObject({
    kept: 1,
    removed: 0,
    entries: [{ path: "keep", result: "kept", reason: "Has edits" }],
  });
  service.worktreeResult({
    time: Date.now(),
    removed: [{ root: "gone", branch: "feature", project: "project" }],
    kept: [],
  });
  expect((await service.read()).report).toMatchObject({ removed: 1, kept: 0 });
  await service.close();
});

test("feedback delivery posts exactly the reviewed report and respects a mode change during review", async () => {
  using db = new Database(":memory:");
  const sent: string[] = [];
  let mode: typeof defaults.agentFeedback = "on-request";
  const service = agentFeedback(
    db,
    () => mode,
    "https://feedback.example.test/report",
    async (url, init) => {
      expect(url.origin).toBe(service.destination!);
      expect(init.redirect).toBe("error");
      sent.push(JSON.parse(String(init.body)).report);
      return new Response(null, { status: 204 });
    },
  );
  let preview = "";
  const caller: Caller = {
    thread: "thread-id",
    turn: "turn-id",
    root: "/home/user/app",
    provider: "codex",
    access: "full-access",
    delegate: false,
    signal: new AbortController().signal,
    ask: async ({ detail }) => {
      preview = detail;
      return { allow: true };
    },
  };
  const submit = () =>
    service.tool.run(
      { report: "Failure in /home/user/app for test@example.org", userRequested: true },
      caller,
      caller.signal,
    );
  await submit();
  expect(preview).not.toContain("test@example.org");
  expect(preview).not.toContain(caller.root);
  expect(sent).toEqual([preview]);
  caller.ask = async () => {
    mode = "off";
    return { allow: true };
  };
  await expect(submit()).rejects.toThrow("settings changed");
  expect(sent).toHaveLength(1);
});
