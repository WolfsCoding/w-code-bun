import { expect, test } from "bun:test";
import type { ToolStep } from "@w-code/agents";
import { kinds, packFrame, readFrame } from "./calls";
import { frameOf, maxHeight, maxTitle, minHeight } from "./frame";
import { checkPlace } from "./open";
import { maxSent, saidDuring, sentMessage } from "./sent";
import { skillFileProblem, skillProblem } from "./skill";
import { withSteps } from "./transcript";

const completed = (name: string, output: string): ToolStep => ({
  name: "mcp__w-code__" + name,
  id: "tool",
  status: "completed",
  output,
});

test("frame links keep their original id syntax and clamp finite heights", () => {
  const id = "a".repeat(36);
  const read = (frame: unknown) =>
    frameOf(completed("html_render", JSON.stringify({ frame, extra: 1 })));
  const frame = { id, title: "  ", height: -1, extra: true };
  expect(read(frame)).toStrictEqual({ id, title: "HTML", height: minHeight });
  const title = "x".repeat(maxTitle);
  expect(read({ ...frame, title: " " + title + "y", height: 1e9 })).toStrictEqual({
    id,
    title,
    height: maxHeight,
  });
  for (const bad of [
    null,
    1,
    { ...frame, id: id.toUpperCase() },
    { ...frame, title: 1 },
    { ...frame, height: "80" },
  ])
    expect(read(bad)).toBeUndefined();
  const overflow = JSON.stringify({ frame }).replace("-1", "1e999");
  expect(frameOf(completed("html_render", overflow))).toBeUndefined();
  expect(frameOf(completed("html_render", "{"))).toBeUndefined();
  expect(frameOf(completed("other", JSON.stringify({ frame })))).toBeUndefined();
});

test("replaying tool steps replaces cached messages once and keeps whitespace and step order", () => {
  const text = "  hello \n";
  const step = completed("send_to_user", JSON.stringify({ sentMessage: text, extra: true }));
  const cached = {
    role: "assistant" as const,
    turnId: "turn",
    text: "",
    stepCount: 2,
    sent: [{ stepIndex: 2, text }],
    workMessages: [{ stepIndex: 1, text: "working" }],
  };
  const replay = withSteps(cached, (id) =>
    id === "turn" ? [{ ...step, agent: "child" }, step] : undefined,
  );
  expect(saidDuring(replay)).toStrictEqual(saidDuring(cached));
  expect(saidDuring(replay)).toStrictEqual([...cached.workMessages, { stepIndex: 2, text, sent: true }]);
  expect(sentMessage({ ...step, status: "failed" })).toBeUndefined();
  for (const output of ["{", "null", "[]", '{"sentMessage":"  "}', '{"sentMessage":1}'])
    expect(sentMessage({ ...step, output })).toBeUndefined();
  expect(
    sentMessage({ ...step, output: JSON.stringify({ sentMessage: "x".repeat(maxSent + 1) }) }),
  ).toHaveLength(maxSent);
});

test("editor positions stay one-based safe integers with the original error", () => {
  expect(checkPlace(null)).toBeUndefined();
  expect(checkPlace(undefined)).toBeUndefined();
  expect(checkPlace({ line: 1, extra: 2 })).toStrictEqual({ line: 1, column: undefined });
  const end = { line: Number.MAX_SAFE_INTEGER, column: 1 };
  expect(checkPlace(end)).toStrictEqual(end);
  for (const value of [0, -1, 0.1, null, "1", NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => checkPlace({ line: value })).toThrow(new Error("Invalid position"));
    expect(() => checkPlace({ line: 1, column: value })).toThrow(new Error("Invalid position"));
  }
});

test("skills report the first invalid field and reject reserved or conflicting paths", () => {
  const skill = { name: "code-2", description: " when ", body: " steps " };
  expect(skillProblem(skill, [])).toBeUndefined();
  expect(skillProblem({ ...skill, name: "a--b", body: "" }, [])?.field).toBe("name");
  expect(skillProblem({ ...skill, description: " " }, [])?.field).toBe("description");
  expect(skillProblem({ ...skill, body: "\n" }, [])?.field).toBe("body");
  expect(skillFileProblem("scripts/run.sh", [])).toBeUndefined();
  for (const path of [null, 1, "x//file", "a/../b", "LPT1.txt", "a ".repeat(101)])
    expect(skillFileProblem(path, [])).toBe("Enter a name such as scripts/check.sh.");
  expect(skillFileProblem("skill.md", [])).toBe("W Code writes this file itself.");
  expect(skillFileProblem("A/b", ["a"])).toBe("There is already a file with this name.");
});

test("socket frames have a big-endian id, a kind byte, and a view of the exact payload", () => {
  const part = new Uint8Array([99, 0, 255, 128, 99]).subarray(1, 4);
  const wire = packFrame(0x89abcdef, kinds.part, part);
  expect([...wire]).toEqual([0x89, 0xab, 0xcd, 0xef, 2, 0, 255, 128]);
  const frame = readFrame(wire.buffer);
  expect(frame.id).toBe(0x89abcdef);
  expect(frame.kind).toBe(kinds.part);
  expect(frame.data.buffer).toBe(wire.buffer);
  expect(frame.data).toEqual(part);
  expect(readFrame(packFrame(0, kinds.ready).buffer).data).toHaveLength(0);
  const unknownKind: number = readFrame(new Uint8Array([0, 0, 0, 1, 255]).buffer).kind;
  expect(unknownKind).toBe(255);
  for (let size = 0; size < 5; size++)
    expect(() => readFrame(new ArrayBuffer(size))).toThrow(RangeError);
});
