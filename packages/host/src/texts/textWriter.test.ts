import { expect, test } from "bun:test";
import { defaults } from "@w-code/preferences";
import { textWriter } from "./texts";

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
