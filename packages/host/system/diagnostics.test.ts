import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost, type HostOptions } from "../index";
import { eventLog } from "./eventLog";
import { processTree } from "./processes";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "wcb-diagnostics-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

test("the log keeps what happened, and the next start sees whether the app was closed", () => {
  const file = join(folder, "state.jsonl");
  const first = eventLog(file);
  first.turn({ provider: "codex", outcome: "completed", seconds: 3 });
  first.close();
  first.request("usage", Error("hunter2"));
  const second = eventLog(file);
  // The same failure again and again is one line.
  for (let i = 0; i < 5; i++) second.request("usage", Error("hunter2"));
  second.request("models", Error("hunter2"));
  // This one ends without being closed, in the middle of a line.
  const kinds = () => second.list().map((event) => event.event);
  expect(kinds()).toEqual(["request", "request", "start", "stop", "turn", "start"]);
  const third = eventLog(file);
  expect(third.list().map((event) => event.event)).toEqual(["start", "unclean", ...kinds().slice(2)]);
  third.clear();
  expect(third.list().map((event) => event.event)).toEqual(["start"]);
  second.close();
  third.close();
});

test("an error that ends the app is in the log without its message", async () => {
  const file = join(folder, "state.jsonl");
  const app = Bun.spawn(
    [
      process.execPath,
      "-e",
      `import { eventLog } from ${JSON.stringify(join(import.meta.dir, "eventLog.ts"))};
      eventLog(${JSON.stringify(file)});
      setTimeout(() => { throw RangeError("hunter2"); });`,
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  expect(await app.exited).not.toBe(0);
  const log = eventLog(file);
  expect(log.list()).toMatchObject([
    { event: "start" },
    { event: "unclean" },
    { event: "crash", problem: { name: "RangeError" } },
    { event: "start" },
  ]);
  expect(await readFile(file, "utf8")).not.toContain("hunter2");
  log.close();
});

test("a full log makes room and keeps the one before", () => {
  const file = join(folder, "state.jsonl");
  const line = JSON.stringify({ time: 1, event: "stop" }) + "\n";
  writeFileSync(file, line.repeat(40000));
  writeFileSync(file + ".old", "older\n");
  const log = eventLog(file);
  expect(log.list()).toHaveLength(200);
  expect(log.size()).toBeLessThan(line.length * 40000 + 200);
  expect(existsSync(file + ".old")).toBe(true);
  log.close();
});

test("the processes are the app's own, without another that got an ended one's number", () => {
  const item = (pid: number, parent: number, started: number) => ({
    pid,
    parent,
    started,
    name: "p" + pid,
    cpu: 0,
    memory: 1,
  });
  const all = [
    item(1, 0, 1),
    item(5, 1, 50),
    item(6, 5, 60),
    item(7, 6, 70),
    item(8, 5, 10),
    item(9, 5, 80),
    item(10, 9, 90),
  ];
  expect(processTree(all, 5, 9).map(({ pid, depth }) => [pid, depth])).toEqual([
    [5, 0],
    [6, 1],
    [7, 2],
  ]);
  expect(processTree(all, 99)).toEqual([]);
});

async function open(extra: Partial<HostOptions> = {}) {
  const host = startHost({
    root: folder,
    database: join(folder, "state.sqlite"),
    assets: join(import.meta.dir, "../../../examples/frontend"),
    run: async () => {
      throw Error("hunter2 in the answer");
    },
    ...extra,
  });
  const post = (method: string, body: unknown) =>
    fetch(host.origin + "/api/" + method, {
      method: "POST",
      headers: { authorization: "Bearer " + new URL(host.url).hash.slice(1), origin: host.origin },
      body: JSON.stringify(body),
    });
  return { host, post };
}

test("a report from the host holds its failures and nothing the user wrote", async () => {
  const shown: string[] = [];
  const { host, post } = await open({ revealEntry: (path) => shown.push(path) });
  try {
    expect((await post("read", [folder, "hunter2-secret.txt"])).status).toBe(400);
    expect((await post("hunter2", ["hunter2"])).status).toBe(400);
    await post("pageError", [{ name: "TypeError", message: "hunter2", at: ["a (main.js:1:2)"] }]);
    const turn = await post("run", {
      id: "t",
      turnId: "u",
      workspace: folder,
      project: folder,
      provider: "codex",
      access: "read-only",
      prompt: "hunter2 is the password",
    });
    await turn.text();
    const report = await (await post("diagnostics", [])).json();
    expect(report.processes[0]).toMatchObject({ pid: process.pid, depth: 0 });
    expect(report.processes[0].memory).toBeGreaterThan(1024 * 1024);
    expect(report.tools).toEqual([]);
    expect(report.events.map((event: { event: string }) => event.event)).toContain("page");
    expect(await (await post("saveDiagnostics", [])).json()).toBe(true);
    const text = await readFile(shown[0], "utf8");
    expect(text).toContain("The request read was refused or failed");
    expect(text).toContain("Codex turn failed");
    expect(text).toContain("TypeError at a (main.js:1:2)");
    const logs = join(folder, "logs");
    for (const name of await readdir(logs)) {
      const content = await readFile(join(logs, name), "utf8");
      expect(content).not.toContain("hunter2");
      expect(content).not.toContain(folder);
      expect(content).not.toContain(JSON.stringify(folder).slice(1, -1));
    }
  } finally {
    await host.close();
  }
});

test("a custom frontend gets no diagnostics", async () => {
  const { host, post } = await open({ frontend: "custom" });
  try {
    expect(await (await post("diagnostics", [])).text()).toBe(
      "Diagnostics require the built-in workbench.",
    );
    expect(existsSync(join(folder, "logs"))).toBe(false);
  } finally {
    await host.close();
  }
});
