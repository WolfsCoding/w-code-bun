import { jiraProjects } from "./jira";
import { expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { createApi, fetchLayer, forgeApi, ServiceError } from "./http";
import { providerCall } from "./operation";

const api = forgeApi("Test", "https://forge.invalid/api", { authorization: "secret" });

test("interrupting a request aborts the active redirect hop", async () => {
  const pending = Promise.withResolvers<AbortSignal>();
  let count = 0;
  const request = fetchLayer(async (_, { signal }) => {
    if (++count === 1) return Response.redirect("https://forge.invalid/api/next");
    pending.resolve(signal!);
    return new Promise<Response>((_, reject) => {
      signal!.addEventListener("abort", () => reject(Error("aborted")), { once: true });
    });
  });
  const fiber = Effect.runFork(api.json("/first").pipe(Effect.provide(request)));
  const signal = await pending.promise;
  expect(signal.aborted).toBeFalse();
  await Effect.runPromise(Fiber.interrupt(fiber));
  expect(signal.aborted).toBeTrue();
  expect(count).toBe(2);
});

test("interrupting one provider call leaves concurrent users of the same API running", async () => {
  const started = Promise.withResolvers<void>();
  const signals = new Map<string, AbortSignal>();
  const release = Promise.withResolvers<void>();
  const client = createApi("Test", "https://forge.invalid", {}, async (url, init) => {
    const path = new URL(url).pathname;
    signals.set(path, init.signal!);
    if (signals.size === 2) started.resolve();
    await release.promise;
    return Response.json(path);
  });
  const read = (path: string) =>
    providerCall(async () => {
      await Promise.resolve();
      return client.get<string>(path);
    }, String);
  const first = Effect.runFork(read("/one"));
  const second = Effect.runPromise(read("/two"));
  await started.promise;
  await Effect.runPromise(Fiber.interrupt(first));
  expect(signals.get("/one")?.aborted).toBe(true);
  expect(signals.get("/two")?.aborted).toBe(false);
  release.resolve();
  expect(await second).toBe("/two");
});

test("transport errors conceal credentials and preserve service status errors", async () => {
  const send = (failure: Error) =>
    Effect.runPromise(
      api.send("/test").pipe(
        Effect.provide(
          fetchLayer(async () => {
            throw failure;
          }),
        ),
      ),
    );
  await expect(send(Error("secret"))).rejects.toMatchObject({
    _tag: "TransportError",
    message: "Could not reach Test at forge.invalid. Check your connection and the address.",
  });
  const rejected = new ServiceError("denied", 403);
  await expect(send(rejected)).rejects.toBe(rejected);
});

test("a later Jira page failure aborts pagination without returning partial results", async () => {
  const offsets: number[] = [];
  const api = createApi("Jira", "https://forge.invalid/api", {}, async (url) => {
    const start = Number(new URL(url).searchParams.get("startAt"));
    offsets.push(start);
    if (start > 0) return new Response("", { status: 429 });
    const length = Number(new URL(url).searchParams.get("maxResults"));
    return Response.json({
      values: Array.from({ length }, (_, i) => ({ key: String(i), name: "Project" })),
    });
  });
  await expect(jiraProjects(api)).rejects.toMatchObject({ _tag: "ServiceError", status: 429 });
  expect(offsets.length).toBe(2);
  expect(offsets[0]).toBe(0);
  expect(offsets[1]).toBeGreaterThan(0);
});
