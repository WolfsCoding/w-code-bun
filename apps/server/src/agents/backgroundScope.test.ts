import { expect, test } from "bun:test";
import { Effect } from "effect";
import type { AgentProcess } from "@w-code/agents";
import type { Job } from "@w-code/contracts";
import { BackgroundProcesses, backgroundProcessesLayer } from "./background";

test("scope shutdown releases a stalled CLI lease and rejects late process callbacks", async () => {
  let acquired = 0;
  let released = 0;
  let changes = 0;
  const stopped: string[] = [];
  const layer = backgroundProcessesLayer({
    wake: async () => {
      changes++;
    },
    busy: () => false,
    dropped: () => false,
    changed: () => changes++,
    use() {
      acquired++;
      return () => {
        released++;
      };
    },
  });
  const process = (id: string): AgentProcess => ({
    close: () => stopped.push(id),
    output: async () => "",
    run: async () => {},
    stop() {},
  });
  const job: Job = {
    id: "a",
    prompt: "test",
    workspace: "/",
    provider: "codex",
    model: "",
    access: "auto",
  };
  const open = Effect.gen(function* () {
    const left = yield* BackgroundProcesses;
    const first = left.keep(job, "/").background;
    const late = left.keep({ ...job, id: "b" }, "/").background;
    first.opened(process("a"));
    return { left, first, late };
  });
  const { left, first, late } = await Effect.runPromise(open.pipe(Effect.provide(layer)));
  expect(stopped).toEqual(["a"]);
  expect(released).toBe(1);
  late.opened(process("b"));
  for (const background of [first, late]) {
    background.changed([{ id: "late", started: 0 }]);
    background.woke("late");
    background.ended();
  }
  await Bun.sleep(0);
  expect(stopped).toEqual(["a", "b"]);
  expect([acquired, released, changes]).toEqual([1, 1, 0]);
  expect(left.list()).toEqual([]);
});
