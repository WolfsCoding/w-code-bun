import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { PageFiles } from "./files";
import { PageRenderer, pageRendererLayer } from "./htmlRender";
import { PreviewProbe, waitForPreview } from "./preview";

test("failed image reads release each handle before the next image and never publish a partial page", async () => {
  const events: string[] = [];
  const files = Layer.succeed(PageFiles, {
    canonical: Effect.succeed,
    size: () => Effect.succeed(0),
    text: () => Effect.succeed(""),
    open: () =>
      Effect.sync(() => {
        events.push("open");
        return {
          stat: async () => ({ size: 2 }),
          readFile: async () => {
            throw Error("missing");
          },
          close: async () => {
            events.push("close");
          },
        };
      }),
  });
  const layer = pageRendererLayer({
    add: () => {
      events.push("add");
      return crypto.randomUUID();
    },
  }).pipe(Layer.provide(files));
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const renderer = yield* PageRenderer;
      return yield* renderer
        .render(
          { title: "Test", html: '<img src="a.png"><img src="b.png"><img src="a.png">' },
          { root: process.cwd(), thread: "thread", access: "approval-required" },
        )
        .pipe(Effect.flip);
    }).pipe(Effect.provide(layer)),
  );
  expect(result._tag).toBe("PageError");
  expect(result.message).toContain("a.png, b.png");
  expect(events).toEqual(["open", "close", "open", "close"]);
});

test("abort interrupts an outstanding local probe and removes the pending retry", async () => {
  const stop = new AbortController();
  const entered = Promise.withResolvers<void>();
  let released = 0;
  const waiting = Effect.runPromise(
    waitForPreview("http://127.0.0.1:4321", stop.signal).pipe(
      Effect.provideService(PreviewProbe, {
        reach: () =>
          Effect.gen(function* () {
            entered.resolve();
            yield* Effect.never;
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                released++;
              }),
            ),
          ),
      }),
    ),
  );
  await entered.promise;
  stop.abort();
  expect(await waiting).toBeFalse();
  expect(released).toBe(1);
});
