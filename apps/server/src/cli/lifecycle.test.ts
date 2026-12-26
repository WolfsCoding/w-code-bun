import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer } from "effect";
import { ProfileInUse } from "@w-code/server";
import { Shutdown } from "./lifecycle";
import { HostLifecycle, serveEffect } from "./serve";

function fixture(failure?: "start" | "close" | "locked") {
  const profile = mkdtempSync(join(tmpdir(), "wcb-cli-effect-"));
  const events: string[] = [];
  const signals = new EventEmitter();
  const host = Layer.succeed(HostLifecycle, {
    lock() {
      if (failure === "locked") throw new ProfileInUse();
      events.push("lock");
      return () => {
        events.push("unlock");
      };
    },
    account: () => ({
      reader: () => undefined,
      close: async () => {
        events.push("account closed");
      },
    }),
    sweep() {
      events.push("sweep");
    },
    start({ remote }) {
      events.push("start");
      if (failure === "start") throw Error("cannot start");
      remote?.stop?.();
      return {
        close: async () => {
          events.push("host closed");
          if (failure === "close") throw Error("cannot close");
        },
      };
    },
  });
  const program = serveEffect({ profile, assets: profile, kind: "serve" }).pipe(
    Effect.scoped,
    Effect.provide(host),
    Effect.provide(Shutdown.layer(signals)),
  );
  return {
    events,
    signals,
    program,
    profile,
    [Symbol.dispose]() {
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

test("host lock transfers at startup and the host closes before the account", async () => {
  using f = fixture();
  await Effect.runPromise(f.program);
  expect(f.events).toEqual(["lock", "sweep", "start", "unlock", "host closed", "account closed"]);
  expect(f.signals.eventNames()).toEqual([]);
});
test("startup failure releases the lock, account and signal handlers", async () => {
  using f = fixture("start");
  const error = await Effect.runPromise(Effect.flip(f.program));
  expect(error).toMatchObject({ _tag: "CliError", message: "cannot start" });
  expect(f.events).toEqual(["lock", "sweep", "start", "unlock", "account closed"]);
  expect(f.signals.eventNames()).toEqual([]);
});
test("a failing host finalizer still closes the account", async () => {
  using f = fixture("close");
  await expect(Effect.runPromise(f.program)).rejects.toThrow("cannot close");
  expect(f.events.slice(-2)).toEqual(["host closed", "account closed"]);
  expect(f.signals.eventNames()).toEqual([]);
});
test("SIGTERM while waiting drops the marker and never acquires the profile", async () => {
  using f = fixture("locked");
  const pending = Effect.runPromise(f.program);
  const marker = join(f.profile, "host.waiting");
  expect(existsSync(marker)).toBeTrue();
  f.signals.emit("SIGTERM");
  await pending;
  expect(f.events).toEqual([]);
  expect(f.signals.eventNames()).toEqual([]);
  expect(existsSync(marker)).toBeFalse();
});
