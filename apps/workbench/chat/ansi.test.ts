import { expect, test } from "bun:test";
import { readAnsi } from "./ansi";

const shown = (text: string) =>
  readAnsi(text)
    .map((run) => run.text)
    .join("");

test("plain output stays one piece", () => {
  expect(readAnsi("a\r\nb\n")).toEqual([{ text: "a\nb\n" }]);
  expect(readAnsi("")).toEqual([]);
});

test("reads colors and text styles, and resets them", () => {
  expect(readAnsi("\x1b[1;32mok\x1b[0m plain \x1b[91;44mbad\x1b[39m bg")).toEqual([
    { text: "ok", style: { bold: true, color: "var(--ansi-2)" } },
    { text: " plain " },
    { text: "bad", style: { color: "var(--ansi-9)", background: "var(--ansi-4)" } },
    { text: " bg", style: { color: undefined, background: "var(--ansi-4)" } },
  ]);
  expect(readAnsi("\x1b[38;5;196ma\x1b[38;2;1;2;3;1mb\x1b[48;5;232mc").map((run) => run.style)).toEqual([
    { color: "rgb(255,0,0)" },
    { color: "rgb(1,2,3)", bold: true },
    { color: "rgb(1,2,3)", bold: true, background: "rgb(8,8,8)" },
  ]);
});

test("a progress line that is written again and again shows once", () => {
  expect(shown("10%\r50%\r100%\ndone")).toBe("100%\ndone");
  expect(shown("downloading\r\x1b[Kok\n")).toBe("ok\n");
  expect(shown("a\nb\nc\x1b[2A\r\x1b[2KA\x1b[2B!")).toBe("A\nb\nc!");
  expect(shown("ab\b\bcd")).toBe("cd");
});

test("a program that clears the screen starts over", () => {
  expect(shown("old\n\x1b[2J\x1b[Hnew\nrow\x1b[1;1HN")).toBe("New\nrow");
  expect(shown("one\ntwo\x1b[1A\r\x1b[J")).toBe("");
});

test("what a terminal does not print stays out, also when it is cut off", () => {
  expect(shown("\x1b]0;title\x07a\x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\\x07\x1b(B!")).toBe("alink!");
  expect(shown("a\x1b[3")).toBe("a");
  expect(shown("a\x1b")).toBe("a");
});

test("odd output cannot make the page hold far more than was printed", () => {
  const text = "\x1b[999999999B\x1b[999999999Cx\n".repeat(50);
  expect(shown(text).length).toBeLessThan(50 * 400);
});
