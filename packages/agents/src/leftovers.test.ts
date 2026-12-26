import { expect, test } from "bun:test";
import { join } from "node:path";
import { runAgentWith, type AgentEvent } from ".";
import { startCli } from "./process";

const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");

test("a turn is over once Claude answered, even when its process stays", async () => {
  const events: AgentEvent[] = [];
  const signal = new AbortController().signal;
  await runAgentWith(
    { provider: "claude", cwd: import.meta.dir, prompt: "hi", access: "full-access", signal },
    (event) => events.push(event),
    [process.execPath, fake, "claude", "lingers"],
  );
  expect(events.at(-1)).toEqual({ type: "status", value: "done" });
}, 10_000);

test("a process that ended is gone, even when something it started holds its output open", async () => {
  const leaves = {
    win32: ["cmd.exe", "/d", "/c", "echo {}& start /b ping -n 20 127.0.0.1 & exit 3"],
    other: ["sh", "-c", "echo {}; sleep 20 & exit 3"],
  };
  const cli = startCli(process.platform === "win32" ? leaves.win32 : leaves.other, {
    cwd: import.meta.dir,
    signal: new AbortController().signal,
  });
  const said: object[] = [];
  await cli.read((frame) => said.push(frame));
  expect(said).toEqual([{}]);
  expect((await cli.failure("it"))?.message).toBe("it exited with code 3");
}, 10_000);
