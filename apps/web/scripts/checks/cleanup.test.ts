import { expect, test } from "bun:test";
import { withCleanup } from "./cleanup";

test("profile removal waits for both hosts and the browser after a failed check", async () => {
  const order: string[] = [];
  const assertion = Error("assertion failed");
  const started = Promise.withResolvers<void>();
  const shutdown = Promise.withResolvers<void>();
  const check = withCleanup(async (defer) => {
    defer(async () => order.push("remove profile"));
    defer(async () => {
      started.resolve();
      await shutdown.promise;
      order.push("host");
    });
    defer(async () => order.push("browser"));
    defer(async () => order.push("custom host"));
    throw assertion;
  });
  await started.promise;
  expect(order).toEqual(["custom host", "browser"]);
  shutdown.resolve();
  await expect(check).rejects.toBe(assertion);
  expect(order).toEqual(["custom host", "browser", "host", "remove profile"]);
});

test("a failed cleanup does not hide the original error or skip later cleanup", async () => {
  const setup = Error("browser setup failed");
  const close = Error("host close failed");
  let removed = false;
  const error = await withCleanup(async (defer) => {
    defer(async () => {
      removed = true;
    });
    defer(async () => {
      throw close;
    });
    throw setup;
  }).catch((cause) => cause);
  expect(removed).toBe(true);
  expect(error).toBeInstanceOf(AggregateError);
  expect(error.cause).toBe(setup);
  expect(error.errors).toEqual([setup, close]);
});

test("a cleanup failure by itself fails the check", async () => {
  const close = Error("host close failed");
  await expect(
    withCleanup(async (defer) => {
      defer(async () => {
        throw close;
      });
    }),
  ).rejects.toBe(close);
});
