import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentWith, type AgentEvent, type RunInput, type Steer } from "./index";
import type { AgentProcess, BackgroundCommand, Emit } from "./provider";

const fake = join(import.meta.dir, "fixtures", "fake-background.ts");
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** What happened, as lines, and a way to wait for one of them. */
function watcher() {
  const seen: string[] = [];
  const waiting = new Set<() => void>();
  return {
    seen,
    note(line: string) {
      seen.push(line);
      for (const check of waiting) check();
    },
    /** Resolves once `count` lines are `line`. */
    until: (line: string, count = 1) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (seen.filter((item) => item === line).length < count) return;
          waiting.delete(check);
          resolve();
        };
        waiting.add(check);
        check();
      }),
  };
}
/** Starts the stand-in on `prompt`. Its commands end once their file is written. */
function start(prompt: string, { keep = true, awaits = [] as string[], ...extra } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "wcb-background-"));
  folders.push(folder);
  const file = (id: string) => join(folder, id);
  const watch = watcher();
  const emit: Emit = (event: AgentEvent) => {
    if (event.type === "text") watch.note(event.value.trim());
    if (event.type === "status") watch.note(event.value);
    if (event.type === "tool") watch.note(`${event.value.name} ${event.value.status}`);
  };
  let process!: AgentProcess;
  let steer: Steer | undefined;
  let commands: BackgroundCommand[] = [];
  const stop = new AbortController();
  const input: RunInput = {
    provider: "claude",
    cwd: import.meta.dir,
    prompt: prompt.replace(/\{(\w+)\}/g, (_, id) =>
      JSON.stringify({ id, until: file(id), description: "Run " + id }),
    ),
    access: "full-access",
    signal: stop.signal,
    steering: (next) => (steer = next),
    ...(extra as Partial<RunInput>),
    background: keep
      ? {
          opened: (opened) => (process = opened),
          changed(next) {
            commands = next;
            watch.note("commands " + next.map(({ id }) => id).join());
          },
          awaits: (id) => awaits.includes(id),
          rests: () => watch.note("rests"),
          woke: (news) => watch.note("woke: " + news),
          ended: () => watch.note("ended"),
        }
      : undefined,
  };
  const done = runAgentWith(input, emit, [globalThis.process.execPath, fake]);
  return {
    ...watch,
    done,
    stop,
    end: (id: string) => Bun.write(file(id), ""),
    commands: () => commands,
    process: () => process,
    steer: (text: string) => steer!(text),
    turn: (prompt?: string, signal = new AbortController().signal) =>
      process.run({ prompt, signal, steering: (next) => (steer = next) }, emit),
    pid: async (id: string) => Number(/pid (\d+)/.exec(await process.output(id))![1]),
  };
}
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

test("a turn ends while its command runs on, and Claude gets a turn when that ends", async () => {
  const run = start("RUN {build}\nStarted it");
  await run.done;
  expect(run.seen.slice(-2)).toEqual(["done", "rests"]);
  expect(run.commands()).toMatchObject([
    { id: "build", step: "step-build", command: "bun run build", description: "Run build" },
  ]);
  const pid = await run.pid("build");
  expect(alive(pid)).toBeTrue();

  // The process takes the next message with its command still running.
  await run.turn("What next?");
  expect(run.seen).toContain("Answer to What next?");
  expect(alive(pid)).toBeTrue();

  await run.end("build");
  await run.until('woke: Background command "Run build" completed (exit code 0)');
  await run.turn();
  expect(run.seen).toContain('Read: Background command "Run build" completed (exit code 0)');
  await run.until("ended");
  expect(alive(pid)).toBeFalse();
  await expect(run.turn("Too late")).rejects.toThrow("The agent's process ended.");
}, 8000);

test("a message sent while Claude wakes is answered after the turn it began", async () => {
  const run = start("RUN {build}\nRUN {serve}");
  await run.done;
  await run.end("build");
  await run.until('woke: Background command "Run build" completed (exit code 0)');
  await run.turn("Hello");
  const answers = run.seen.filter((line) => /^(Read|Answer)/.test(line));
  expect(answers).toEqual([
    'Read: Background command "Run build" completed (exit code 0)',
    "Answer to Hello",
  ]);
  run.process().close();
  await run.until("ended");
}, 8000);

test("stopping one command leaves the others and does not wake Claude", async () => {
  const run = start("RUN {build}\nRUN {serve}");
  await run.done;
  const [build, serve] = [await run.pid("build"), await run.pid("serve")];
  run.process().stop("build");
  await run.until("commands serve", 1);
  expect(alive(build)).toBeFalse();
  expect(alive(serve)).toBeTrue();
  run.process().stop("serve");
  await run.until("ended");
  expect(alive(serve)).toBeFalse();
  expect(run.seen.filter((line) => line.startsWith("woke"))).toEqual([]);
}, 8000);

test("closing the process and stopping a later turn take the commands along", async () => {
  const closed = start("RUN {serve}");
  await closed.done;
  const first = await closed.pid("serve");
  closed.process().close();
  await closed.until("ended");
  expect(alive(first)).toBeFalse();

  const stopped = start("RUN {serve}");
  await stopped.done;
  const second = await stopped.pid("serve");
  const stop = new AbortController();
  const turn = stopped.turn('BLOCK {"id":"other","until":"never"}', stop.signal);
  await stopped.until("running", 2);
  // As a request would, and not from within the output of the process.
  await new Promise(setImmediate);
  stop.abort();
  await expect(turn).rejects.toThrow("Aborted");
  expect(alive(second)).toBeFalse();
}, 8000);

test("nothing outlives a turn that nobody keeps", async () => {
  const run = start("RUN {serve}\nStarted it", { keep: false });
  await run.done;
  expect(run.seen.at(-1)).toBe("done");
}, 8000);

test("a command the agent waits for keeps the turn open", async () => {
  const run = start("RUN {build}\nRUN {serve}\nStarted both", { awaits: ["build"] });
  await run.until("waiting");
  expect(await run.steer("And now?")).toBeTrue();
  await run.until("Answer to And now?");
  expect(run.seen).not.toContain("done");
  await run.end("build");
  await run.done;
  expect(run.seen).toContain('Read: Background command "Run build" completed (exit code 0)');
  expect(run.seen.filter((line) => line.startsWith("woke"))).toEqual([]);
  expect(run.commands().map(({ id }) => id)).toEqual(["serve"]);
  run.process().close();
  await run.until("ended");
}, 8000);

test("a failed turn keeps its commands", async () => {
  const run = start("RUN {serve}\nFAIL Overloaded");
  await expect(run.done).rejects.toThrow("Overloaded");
  expect(run.seen).toContain("rests");
  expect(alive(await run.pid("serve"))).toBeTrue();
  run.process().close();
  await run.until("ended");
}, 8000);

test("a message moves the command that holds it up to the background", async () => {
  const run = start("BLOCK {serve}\nMoved on");
  await run.until("Bash running");
  expect(await run.steer("Stop waiting")).toBeTrue();
  await run.done;
  expect(run.seen).toContain("Bash completed");
  expect(run.seen).toContain("Answer to Stop waiting");
  expect(run.commands().map(({ id }) => id)).toEqual(["serve"]);
  run.process().close();
  await run.until("ended");
}, 8000);
