import { expect, test } from "bun:test";
import { createThread } from "../app/state";
import { firstMessage, titled } from "./titles";

const thread = { ...createThread("codex", { project: "a" }), title: "make search ignore case" };

test("a generated title replaces the one it was asked for, never one typed meanwhile", () => {
  const apply = titled("Case-insensitive search", thread.title);
  expect(apply(thread)).toEqual({ title: "Case-insensitive search" });
  expect(apply({ ...thread, title: "My own name" })).toEqual({});
});

test("a title comes from the first message the user sent", () => {
  expect(firstMessage(thread)).toBeUndefined();
  const messages = [
    { role: "error" as const, text: "Failed" },
    { role: "user" as const, text: " First " },
    { role: "user" as const, text: "Second" },
  ];
  expect(firstMessage({ ...thread, messages })).toBe("First");
});
