import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost, type HostOptions } from "..";
import { diagnostics } from "./diagnostics";
import { eventLog } from "./eventLog";
import { parsePs, processTree } from "./processes";
import { resources } from "./resources";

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

test("a host that stood still says for how long", async () => {
  const machine = { every: 1e9 };
  const watched = diagnostics(join(folder, "state.sqlite"), {
    desktop: false,
    tools: false,
    projects: () => [],
    machine,
  });
  Bun.sleepSync(3100);
  await new Promise((done) => setTimeout(done));
  expect(watched.log.list()[0]).toMatchObject({ event: "stall", where: "host", seconds: 2 });
  watched.close();
});

test("closing diagnostics twice removes its crash monitor and records one stop", () => {
  const before = process.listenerCount("uncaughtExceptionMonitor");
  const watched = diagnostics(join(folder, "state.sqlite"), {
    desktop: false,
    tools: false,
    projects: () => [],
    machine: { every: 1e9, disk: async () => ({ free: 1, total: 1 }), memory: async () => undefined },
  });
  expect(process.listenerCount("uncaughtExceptionMonitor")).toBe(before + 1);
  watched.close();
  watched.close();
  expect(process.listenerCount("uncaughtExceptionMonitor")).toBe(before);
  expect(watched.log.list().map((entry) => entry.event)).toEqual(["stop", "start"]);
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

test("the app, its window and what the window runs in cannot be stopped", () => {
  const item = (pid: number, parent: number, name: string) => ({
    ...{ pid, parent, name },
    ...{ started: pid, cpu: 0, memory: 1 },
  });
  const tree = processTree(
    [
      item(1, 0, "W Code.exe"),
      item(2, 1, "helper.exe"),
      item(3, 2, "msedgewebview2.exe"),
      item(4, 1, "codex.exe"),
      item(5, 4, "bash.exe"),
    ],
    1,
  );
  expect(tree.filter(({ stoppable }) => stoppable).map(({ name }) => name)).toEqual([
    "codex.exe",
    "bash.exe",
  ]);
});

test("the answer of ps is read with the start of each process", () => {
  const text = `    1     0  12084  0.0 Thu Dec 24 08:05:09 2026 /sbin/launchd
 4021     1 204800 50.0 Thu Dec  3 21:00:00 2026 /Applications/W Code.app/Contents/MacOS/W Code
`;
  expect(parsePs(text, 4)).toEqual([
    {
      ...{ pid: 1, parent: 0, name: "launchd", memory: 12084 * 1024, cpu: 0 },
      started: +new Date(2026, 11, 24, 8, 5, 9),
    },
    {
      ...{ pid: 4021, parent: 1, name: "W Code", memory: 204800 * 1024, cpu: 12.5 },
      started: +new Date(2026, 11, 3, 21),
    },
  ]);
});

async function open(extra: Partial<HostOptions> = {}) {
  const host = startHost({
    root: folder,
    database: join(folder, "state.sqlite"),
    assets: join(import.meta.dir, "../../../../examples/frontend"),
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

test("a process the app started ends with all under it, and no other one does", async () => {
  // Prints the number of a process it starts itself.
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const inner = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "ignore", "ignore"] });
      console.log(inner.pid);
      setInterval(() => {}, 1000);`,
    ],
    { stdin: "ignore", stdout: "pipe", stderr: "ignore" },
  );
  const { host, post } = await open();
  const refusal = async (pid: number, started: number) => {
    const answer = await post("endProcess", [pid, started]);
    expect(answer.status).toBe(400);
    return answer.text();
  };
  try {
    const { value } = await child.stdout.getReader().read();
    const inner = Number(new TextDecoder().decode(value));
    const { processes } = await (await post("diagnostics", [])).json();
    const find = (pid: number) => processes.find((item: { pid: number }) => item.pid === pid);
    expect(find(inner).depth).toBe(find(child.pid).depth + 1);
    const { started } = find(child.pid);
    const ended = "This process has already ended.";
    // A number that now belongs to another process, and a process the app did not start.
    expect(await refusal(child.pid, started - 60000)).toBe(ended);
    expect(await refusal(process.ppid, started)).toBe(ended);
    expect(await refusal(process.pid, find(process.pid).started)).toBe(
      "W Code itself runs in this process.",
    );
    expect(child.exitCode).toBeNull();
    expect(await (await post("endProcess", [child.pid, started])).json()).toBe(true);
    await child.exited;
    expect(() => process.kill(inner, 0)).toThrow();
    expect(await refusal(child.pid, started)).toBe(ended);
  } finally {
    child.kill();
    await host.close();
  }
});

test("memory and disks count as low from their limit until clearly more is free", async () => {
  const GB = 1024 ** 3;
  const total = 100 * GB;
  // Free gigabytes at each look.
  const looks = [4, 0.9, 1.1, 1.3, 0.5];
  const results: unknown[] = [];
  const done = Promise.withResolvers<void>();
  const drive = process.platform === "win32" ? { drive: "D:" } : {};
  const watched = resources(() => ["D:/projects", "//server/share"], {
    every: 1,
    async memory() {
      // Each look begins once the one before is over.
      results.push(watched.low());
      if (results.length > looks.length) done.resolve();
      return { free: (looks[results.length - 1] ?? 4) * GB, total };
    },
    async disk(folder) {
      expect(folder).toBe("D:/projects");
      return { free: (looks[results.length - 1] ?? 4) * 5 * GB, total };
    },
  });
  await done.promise;
  watched.close();
  const low = (free: number) => ({
    memory: { since: expect.any(Number), free: free * GB },
    disk: { since: expect.any(Number), free: free * 5 * GB, ...drive },
  });
  expect(results.slice(1, 6)).toEqual([{}, low(0.9), low(1.1), {}, low(0.5)]);
  const since = (index: number) => (results[index] as ReturnType<typeof low>).memory.since;
  expect(since(3)).toBe(since(2));
  expect(since(5)).toBeGreaterThan(since(3));
  expect(watched.history().every(({ memory }) => memory > 1024 * 1024)).toBe(true);
  expect(watched.history().length).toBeGreaterThan(2);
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
