import { expect, test } from "bun:test";
import { Effect } from "effect";
import { turnSlots } from "./turn";

test("the 19 turns from a burst can work together and a failed provider releases its slot", async () => {
  const run = turnSlots(0);
  const release = Promise.withResolvers<void>();
  const full = Promise.withResolvers<void>();
  let active = 0;
  const turns = Array.from({ length: 19 }, (_, id) =>
    Effect.runPromise(
      run(
        Effect.gen(function* () {
          if (++active === 19) full.resolve();
          yield* Effect.promise(() => release.promise);
          active--;
          if (id === 0) return yield* Effect.fail("failed");
        }),
        new AbortController().signal,
        false,
        () => {},
      ).pipe(Effect.exit),
    ),
  );
  await full.promise;
  expect(active).toBe(19);
  release.resolve();
  const results = await Promise.all(turns);
  expect(results.filter((result) => result._tag === "Failure")).toHaveLength(1);
  expect(active).toBe(0);
});

test("20 pending launches release on start, bounded by 64 outstanding turns including a delegate", async () => {
  const run = turnSlots(0);
  const release = Promise.withResolvers<void>();
  const launched = Promise.withResolvers<void>();
  const firstWave = Promise.withResolvers<void>();
  const full = Promise.withResolvers<void>();
  let active = 0;
  let queued = 0;
  const start = (delegated: boolean) =>
    Effect.runPromise(
      run(
        Effect.promise(async () => {
          active++;
          if (active === 64) full.resolve();
          await release.promise;
        }),
        new AbortController().signal,
        delegated,
        (status) => {
          if (status === "queued" && ++queued === 45) firstWave.resolve();
        },
        Effect.promise(() => launched.promise),
      ),
    );
  const turns = [...Array.from({ length: 64 }, () => start(false)), start(true)];
  await firstWave.promise;
  expect(active).toBe(20);
  launched.resolve();
  await full.promise;
  expect(active).toBe(64);
  release.resolve();
  await Promise.all(turns);
  expect(active).toBe(65);
});

test("a full pool of parents can still run delegates", async () => {
  const run = turnSlots(1);
  const release = Promise.withResolvers<void>();
  const full = Promise.withResolvers<void>();
  const active: string[] = [];
  const queued: string[] = [];
  const start = (name: string, delegated: boolean) =>
    Effect.runPromise(
      run(
        Effect.promise(async () => {
          active.push(name);
          await release.promise;
        }),
        new AbortController().signal,
        delegated,
        (status) => {
          if (status === "queued" && queued.push(name) === 2) full.resolve();
        },
      ),
    );
  const all = [start("a", false), start("b", false), start("c", true), start("d", true)];
  await full.promise;
  expect(active).toEqual(["a", "c"]);
  expect(queued).toEqual(["b", "d"]);
  release.resolve();
  await Promise.all(all);
  expect(active.sort()).toEqual(["a", "b", "c", "d"]);
});
