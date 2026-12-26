import { expect, test } from "bun:test";
import type { OutputFrame } from "@w-code/contracts";
import { commandOutputs } from "./commandOutput";

/** Applies frames the way the workbench does. */
function reader(stream: ReadableStream<Uint8Array>) {
  const source = stream.getReader();
  const shown = { text: "", cut: false };
  return {
    shown,
    async next() {
      const { done, value } = await source.read();
      if (done) return false;
      const frame: OutputFrame = JSON.parse(new TextDecoder().decode(value));
      shown.text = frame.whole ? frame.value : shown.text + frame.value;
      if (frame.whole) shown.cut = !!frame.cut;
      return true;
    },
  };
}
const print = (value: string, whole?: true) => ({ type: "output" as const, step: "s", value, whole });

test("a reader joining between trims sees a bounded tail, then a replacement and a clean end", async () => {
  const outputs = commandOutputs();
  outputs.write("a", print("x".repeat(70000)));
  outputs.write("b", print("other"));
  const page = reader(outputs.follow("a", "s"));
  await page.next();
  expect(page.shown).toEqual({ text: "x".repeat(65536), cut: true });
  outputs.write("a", print("replacement", true));
  outputs.close("a");
  while (await page.next());
  expect(page.shown).toEqual({ text: "replacement", cut: false });
  expect(outputs.end("b", "s")?.value).toBe("other");
});

test("a page that opens a running command gets what it printed so far and then the rest", async () => {
  const outputs = commandOutputs();
  outputs.write("t", print("one\n"));
  const page = reader(outputs.follow("t", "s"));
  await page.next();
  expect(page.shown.text).toBe("one\n");
  outputs.write("t", print("two\n"));
  await page.next();
  outputs.write("other", print("elsewhere"));
  outputs.write("t", print("three"));
  expect(outputs.end("t", "s")).toEqual({ value: "one\ntwo\nthree", whole: true });
  while (await page.next());
  expect(page.shown.text).toBe("one\ntwo\nthree");
});

test("a command opened before it prints anything is followed from its first line", async () => {
  const outputs = commandOutputs();
  const page = reader(outputs.follow("t", "s"));
  await page.next();
  outputs.write("t", print("first"));
  await page.next();
  expect(page.shown.text).toBe("first");
  outputs.close("t");
  expect(await page.next()).toBe(false);
});

test("an agent that repeats its whole output only sends a page what is new or different", async () => {
  const outputs = commandOutputs();
  const stream = outputs.follow("t", "s").getReader();
  const frame = async () => JSON.parse(new TextDecoder().decode((await stream.read()).value));
  await frame();
  outputs.write("t", print("a", true));
  expect(await frame()).toEqual({ value: "a" });
  outputs.write("t", print("ab", true));
  expect(await frame()).toEqual({ value: "b" });
  outputs.write("t", print("x", true));
  expect(await frame()).toEqual({ value: "x", whole: true });
  await stream.cancel();
});

test("a long output keeps its end, from the start of a line, also for a page that fell behind", async () => {
  const outputs = commandOutputs();
  const page = reader(outputs.follow("t", "s"));
  await page.next();
  const lines = Array.from({ length: 20000 }, (_, i) => "line " + i);
  for (const line of lines) outputs.write("t", print(line + "\n"));
  await page.next();
  const all = lines.join("\n") + "\n";
  expect(page.shown.cut).toBe(true);
  expect(all.endsWith(page.shown.text)).toBe(true);
  expect(page.shown.text).toStartWith("line ");
  expect(page.shown.text.length).toBeGreaterThan(65000);
  expect(page.shown.text.length).toBeLessThanOrEqual(65536);
  expect(outputs.end("t", "s")).toEqual({ value: page.shown.text, whole: true, cut: true });
});
