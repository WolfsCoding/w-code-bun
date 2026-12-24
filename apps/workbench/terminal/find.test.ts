import { expect, test } from "bun:test";
import { Terminal } from "@xterm/headless";
import { findMatches, nextMatch } from "./find";

async function shown(output: string, cols = 20) {
  const term = new Terminal({ cols, rows: 4, scrollback: 100, allowProposedApi: true });
  await new Promise<void>((done) => term.write(output, done));
  return term;
}

test("finds text in the scrollback and on the screen, whatever its case", async () => {
  const term = await shown("Error: one\r\n\r\ntwo\r\nthree\r\nfour\r\nan error, ERROR");
  expect(findMatches(term, "error")).toEqual([
    { x: 0, y: 0, length: 5 },
    { x: 3, y: 5, length: 5 },
    { x: 10, y: 5, length: 5 },
  ]);
  expect(findMatches(term, "e(")).toEqual([]);
  expect(findMatches(term, " ")).toEqual([]);
});

test("finds text across the edge where a line wraps, but not across lines", async () => {
  const term = await shown("0123456789\r\nabc\r\ndef", 8);
  expect(findMatches(term, "6789")).toEqual([{ x: 6, y: 0, length: 4 }]);
  expect(findMatches(term, "89")).toEqual([{ x: 0, y: 1, length: 2 }]);
  expect(findMatches(term, "abc def")).toEqual([]);
});

test("counts cells and not characters", async () => {
  const term = await shown("日本 ok 🎉 done e\u0301t");
  expect(findMatches(term, "ok")).toEqual([{ x: 5, y: 0, length: 2 }]);
  expect(findMatches(term, "本")).toEqual([{ x: 2, y: 0, length: 2 }]);
  expect(findMatches(term, "🎉")[0].x).toBe(8);
  const [{ x }] = findMatches(term, "done");
  expect(term.buffer.active.getLine(0)!.getCell(x)!.getChars()).toBe("d");
  expect(findMatches(term, "t")).toEqual([{ x: x + 6, y: 0, length: 1 }]);
});

test("steps from a place in the output and goes around at the ends", () => {
  const matches = [0, 3, 3, 9].map((y, i) => ({ x: i * 2, y, length: 1 }));
  expect(nextMatch(matches, { x: 2, y: 3 }, 1)).toBe(2);
  expect(nextMatch(matches, { x: 2, y: 3 }, -1)).toBe(0);
  expect(nextMatch(matches, { x: 6, y: 9 }, 1)).toBe(0);
  expect(nextMatch(matches, { x: 0, y: 0 }, -1)).toBe(3);
  expect(nextMatch(matches, { x: 0, y: 5 }, -1)).toBe(2);
  expect(nextMatch(matches, undefined, 1)).toBe(0);
  expect(nextMatch(matches, undefined, -1)).toBe(3);
  expect(nextMatch([], undefined, 1)).toBe(-1);
  expect(nextMatch([], undefined, -1)).toBe(-1);
});
