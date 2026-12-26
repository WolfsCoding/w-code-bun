import { expect, test } from "bun:test";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { ProfileInUse } from "@w-code/server/host/profile";
import { HostControl, NoHost } from "@w-code/remote/control";
import { DesktopHosts, takeProfile } from "./lifecycle";
import { DesktopError } from "./nativeEffect";

function twoHosts() {
  const calls: string[] = [];
  const drain = Promise.withResolvers<void>();
  const scope = Scope.makeUnsafe();
  const sessions = Effect.gen(function* () {
    yield* takeProfile(() => ({
      async close() {
        calls.push("account");
      },
    }));
    const hosts = Context.get(yield* Layer.build(DesktopHosts.layer), DesktopHosts);
    const open = (id: string) =>
      hosts.open(
        () => ({
          running: 0,
          async close() {
            if (id === "A") {
              calls.push("A closing");
              await drain.promise;
            }
            calls.push(id + " drained");
          },
        }),
        () => {},
        () => {},
      );
    return { a: yield* open("A"), b: yield* open("B") };
  });
  return {
    ...Effect.runSync(
      sessions.pipe(
        Effect.provideService(HostControl, () => Effect.fail(new NoHost())),
        Scope.provide(scope),
      ),
    ),
    shutdown: Scope.close(scope, Exit.void),
    calls,
    drain,
  };
}

test("the last window waits for a previously closed host before starting shutdown", async () => {
  const { a, b, shutdown, calls, drain } = twoHosts();
  const first = Effect.runPromise(a.close);
  const last = Effect.runPromise(
    b.closeLast.pipe(
      Effect.tap(() => Effect.sync(() => calls.push("shutdown"))),
      Effect.andThen(shutdown),
    ),
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(calls).toEqual(["A closing", "B drained"]);
  drain.resolve();
  await Promise.all([first, last]);
  expect(calls).toEqual(["A closing", "B drained", "A drained", "shutdown", "account"]);
});

test("application scope cleanup waits for detached hosts even without a last-window event", async () => {
  const { a, b, shutdown, calls, drain } = twoHosts();
  const first = Effect.runPromise(a.close);
  await Effect.runPromise(b.close);
  const closing = Effect.runPromise(shutdown);
  expect(calls).toEqual(["A closing", "B drained"]);
  drain.resolve();
  await Promise.all([first, closing]);
  expect(calls).toEqual(["A closing", "B drained", "A drained", "account"]);
});

test("a throwing machine cleanup still waits for the host to drain before reporting failure", async () => {
  const drain = Promise.withResolvers<void>();
  const calls: string[] = [];
  const program = Effect.gen(function* () {
    const hosts = yield* DesktopHosts;
    const session = yield* hosts.open(
      () => ({
        running: 0,
        async close() {
          calls.push("host");
          await drain.promise;
          calls.push("drained");
        },
      }),
      () => {},
      () => {
        calls.push("machines");
        throw Error("machine cleanup failed");
      },
    );
    yield* session.close.pipe(Effect.ensuring(Effect.sync(() => calls.push("finished"))));
  });
  const result = Effect.runPromiseExit(program.pipe(Effect.provide(DesktopHosts.layer)));
  expect(calls).toEqual(["host", "machines"]);
  drain.resolve();
  expect(Exit.isFailure(await result)).toBeTrue();
  expect(calls).toEqual(["host", "machines", "drained", "finished"]);
});

test("startup failure releases the local account after the window, host and machines", async () => {
  const calls: string[] = [];
  const start = Effect.gen(function* () {
    const target = yield* takeProfile(() => ({
      async close() {
        calls.push("account");
      },
    }));
    expect(target.kind).toBe("local");
    const hosts = yield* DesktopHosts;
    const session = yield* hosts.open(
      () => ({
        running: 3,
        async close() {
          calls.push("host");
          await Promise.resolve();
          calls.push("drained");
        },
      }),
      () => calls.push("views"),
      () => calls.push("machines"),
    );
    expect(hosts.running()).toBe(3);
    yield* session.close;
    yield* session.close;
    expect(hosts.running()).toBe(0);
    yield* hosts.open(
      () => {
        throw Error("failed");
      },
      () => calls.push("unexpected"),
      () => {},
    );
  });
  await expect(
    Effect.runPromise(
      start.pipe(
        Effect.provide(DesktopHosts.layer),
        Effect.provideService(HostControl, () => Effect.fail(new NoHost())),
        Effect.scoped,
      ),
    ),
  ).rejects.toBeInstanceOf(DesktopError);
  expect(calls).toEqual(["views", "host", "machines", "drained", "account"]);
});

test("a host with no explicit close drains on scope failure even when native cleanup throws", async () => {
  const calls: string[] = [];
  await expect(
    Effect.runPromise(
      Effect.gen(function* () {
        const hosts = yield* DesktopHosts;
        yield* hosts.open(
          () => ({
            running: 0,
            async close() {
              calls.push("host");
            },
          }),
          () => {
            throw Error("tray");
          },
          () => calls.push("machines"),
        );
        yield* Effect.fail("window");
      }).pipe(Effect.provide(DesktopHosts.layer)),
    ),
  ).rejects.toBeDefined();
  expect(calls).toEqual(["host", "machines"]);
});

test("an existing app is shown, a service is reused and an unanswered profile stays locked", () => {
  const take = takeProfile(() => {
    throw new ProfileInUse();
  }, 0);
  const run = (control: HostControl["Service"]) =>
    Effect.runSync(take.pipe(Effect.provideService(HostControl, control), Effect.scoped));
  expect(() => run(() => Effect.fail(new NoHost()))).toThrow(ProfileInUse);
  const methods: string[] = [];
  const stub = (kind: "app" | "service", shown = true) =>
    ((method: string) => {
      methods.push(method);
      return Effect.succeed(method === "show" ? shown : { kind, url: "local" });
    }) as HostControl["Service"];
  expect(run(stub("app"))).toEqual({ kind: "shown" });
  expect(run(stub("service"))).toEqual({ kind: "remote", url: "local" });
  expect(() => run(stub("app", false))).toThrow(ProfileInUse);
  expect(methods).toEqual(["window", "show", "window", "window", "show"]);
});
