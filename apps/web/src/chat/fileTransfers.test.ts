import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { HostError, HostTransport } from "../app/transport";
import { copyingFor, joinCopying, storePicture, subscribeCopying, transferFiles } from "./fileTransfers";

test("one failed upload keeps the other files, progress and files joining mid-transfer", async () => {
  const thread = "drop";
  const progress: (number | undefined)[] = [];
  const remove = subscribeCopying(() => progress.push(copyingFor(thread)?.copied));
  const uploads: unknown[] = [];
  const layer = Layer.succeed(HostTransport, {
    request(path, body, type) {
      const file = new URL(path, "https://host/").searchParams.get("name");
      uploads.push([file, type, (body as Blob).size]);
      if (file === "lost.bin") {
        expect(joinCopying(thread, [new File(["late"], "extra.txt")])).toBe(true);
        return Effect.fail(new HostError("offline"));
      }
      return Effect.succeed(Response.json("/stored/" + file));
    },
  });
  const files = [
    new File(["ok"], "a.txt"),
    new File(["\0"], "lost.bin"),
    new File([new Uint8Array([255, 0])], "good.bin"),
  ];
  try {
    const result = await Effect.runPromise(
      transferFiles(thread, files, [], true).pipe(Effect.provide(layer)),
    );
    expect(result.added).toEqual([
      { name: "a.txt", text: "ok" },
      { name: "good.bin", file: "/stored/good.bin", size: 2 },
      { name: "extra.txt", text: "late" },
    ]);
    expect(result.failed).toEqual(["lost.bin: offline"]);
    expect(uploads).toEqual([
      ["lost.bin", "application/octet-stream", 1],
      ["good.bin", "application/octet-stream", 2],
    ]);
    expect(progress).toEqual([0, 0, 2, undefined]);
    expect(joinCopying(thread, files)).toBe(false);
  } finally {
    remove();
  }
});

test("interrupting a batch clears its progress and releases the active upload", async () => {
  const started = Promise.withResolvers<void>();
  let released = false;
  const layer = Layer.succeed(HostTransport, {
    request: () =>
      Effect.callback<Response>(() => {
        started.resolve();
        return Effect.sync(() => {
          released = true;
        });
      }),
  });
  const files = [new File(["abc"], "text.txt")];
  const current = [{ name: "large.txt", text: "x".repeat(120000) }];
  const fiber = Effect.runFork(transferFiles("stop", files, current, false).pipe(Effect.provide(layer)));
  await started.promise;
  expect(copyingFor("stop")?.files).toEqual(files);
  await Effect.runPromise(Fiber.interrupt(fiber));
  expect(released).toBe(true);
  expect(copyingFor("stop")).toBeUndefined();
});

test("unreadable image data remains available inline without an upload", async () => {
  const image = { name: "draw.png", image: "data:image/png;base64,%%%" };
  const layer = Layer.succeed(HostTransport, { request: () => Effect.die("unexpected upload") });
  expect(await Effect.runPromise(storePicture(image).pipe(Effect.provide(layer)))).toBe(image);
});
