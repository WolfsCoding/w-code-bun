import { expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { makeCommand } from "./command";

function fixture(fail: boolean) {
  const exit = Promise.withResolvers<number>();
  const started = Promise.withResolvers<void>();
  let killed = 0;
  const command = makeCommand(() => ({
    stdout: new ReadableStream<Uint8Array>({
      start(controller) {
        if (fail) controller.error(Error("broken pipe"));
        else controller.close();
      },
    }),
    stderr: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    }),
    get exited() {
      started.resolve();
      return exit.promise;
    },
    signalCode: null,
    exitCode: null,
    kill() {
      killed++;
      exit.resolve(1);
    },
  }));
  return {
    run: command({ executable: "fake", args: [], env: {}, timeout: 500 }),
    started: started.promise,
    killed: () => killed,
  };
}

test("interrupting a command releases the child once", async () => {
  const child = fixture(false);
  const fiber = Effect.runFork(child.run);
  await child.started;
  await Effect.runPromise(Fiber.interrupt(fiber));
  expect(child.killed()).toBe(1);
});

test("a broken pipe fails the command and releases the child", async () => {
  const child = fixture(true);
  await expect(Effect.runPromise(child.run)).rejects.toMatchObject({
    _tag: "CommandError",
    message: "broken pipe",
  });
  expect(child.killed()).toBe(1);
});
