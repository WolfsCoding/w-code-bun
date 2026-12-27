import { expect, test } from "bun:test";
import { defaults } from "@w-code/preferences";
import { textWriter } from "./texts";

test("three pending titles leave other text generation available and a queued title can stop", async () => {
  const release = Promise.withResolvers<string>();
  const full = Promise.withResolvers<void>();
  const started: string[] = [];
  const texts = textWriter(
    async () => {
      throw Error("finished");
    },
    () => {},
  );
  const submit = (thread: string, kind: "title" | "commit" = "title") =>
    texts
      .write({
        kind,
        thread,
        provider: "codex",
        settings: defaults,
        keys: ["title"],
        prompt: () => {
          started.push(thread);
          if (started.length === 4) full.resolve();
          return release.promise;
        },
      })
      .catch((error: Error) => error.name);
  const titles = ["a", "b", "c", "d", "e"].map((id) => submit(id));
  const commit = submit("commit", "commit");
  await full.promise;
  expect(started.sort()).toEqual(["a", "b", "c", "commit"]);
  texts.cancel("title", "d");
  expect(await titles[3]).toBe("AbortError");
  release.resolve("prompt");
  await Promise.all([...titles, commit]);
  expect(started.at(-1)).toBe("e");
});

test("a call stopped while its prompt is being read never reaches the model", async () => {
  const reading = Promise.withResolvers<string>();
  let asked = 0;
  const texts = textWriter(
    async () => {
      asked++;
      throw Error("asked");
    },
    () => {},
  );
  const call = texts.write({
    kind: "commit",
    thread: "a",
    provider: "codex",
    settings: defaults,
    prompt: () => reading.promise,
    keys: ["subject"],
  });
  expect(texts.cancel("title", "a")).toBeFalse();
  expect(texts.cancel("commit", "a")).toBeTrue();
  reading.resolve("diff");
  expect(await call.catch((error) => error.name)).toBe("AbortError");
  expect(asked).toBe(0);
});

test("a replacement cancels an unresponsive prompt without cancelling the new job", async () => {
  const texts = textWriter(
    async () => {
      throw Error("not called");
    },
    () => {},
  );
  const request = {
    kind: "title",
    thread: "same",
    provider: "codex",
    settings: defaults,
    prompt: () => new Promise<string>(() => {}),
    keys: ["title"],
  } as const;
  const first = texts.write(request).catch((error: Error) => error.name);
  const next = texts.write(request).catch((error: Error) => error.name);
  expect(await first).toBe("AbortError");
  expect(texts.cancel("title", "same")).toBeTrue();
  expect(await next).toBe("AbortError");
  expect(texts.cancel("title", "same")).toBeFalse();
});
