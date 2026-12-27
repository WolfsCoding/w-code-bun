import { expect, test } from "bun:test";
import type { Message } from "@w-code/contracts";
import { createThread } from "../app/state";
import {
  alternateClick,
  createSideChat,
  sideChatsOf,
  sidePrompt,
  sideQuestion,
  sideResult,
  sideRun,
  sideTarget,
} from "./sideChats";

test("the alternate click reverses the side thread target only when there is a panel", () => {
  expect(sideTarget("panel")).toBe("panel");
  expect(sideTarget("main")).toBe("main");
  expect(sideTarget("panel", true)).toBe("main");
  expect(sideTarget("main", true)).toBe("panel");
  expect(sideTarget("panel", false, false)).toBe("main");
  expect(sideTarget("main", true, false)).toBe("main");
  const ctrl = { ctrlKey: true, metaKey: false, button: 0 };
  expect(alternateClick(ctrl, false)).toBeTrue();
  expect(alternateClick(ctrl, true)).toBeFalse();
  expect(alternateClick({ ...ctrl, ctrlKey: false, button: 1 }, false)).toBeTrue();
  expect(alternateClick({ ...ctrl, metaKey: true }, true)).toBeTrue();
});

const said = (role: Message["role"], text: string, finishedAt?: number): Message => ({
  role,
  text,
  finishedAt,
});
const parent = {
  ...createThread("claude", { project: "orbit", worktree: "orbit-2" }),
  model: "claude-opus-5-5",
  access: "auto" as const,
  sessionId: "main",
  messages: [said("user", "Build it"), said("assistant", "Done.", 5), said("user", "Now test it")],
};

test("only /side and /btw ask aside", () => {
  expect(sideQuestion("/side What is a tag?")).toBe("What is a tag?");
  expect(sideQuestion(" /btw one\ntwo ")).toBe("one\ntwo");
  expect(sideQuestion("/side")).toBe("");
  expect(sideQuestion("/sidecar now")).toBeUndefined();
  expect(sideQuestion("see /side now")).toBeUndefined();
});

test("a side chat starts where its thread works, and copies its session on the first request", () => {
  const side = createSideChat(parent);
  expect(side).toMatchObject({
    parent: parent.id,
    side: true,
    project: "orbit",
    worktree: "orbit-2",
    model: "claude-opus-5-5",
    access: "auto",
    messages: [],
  });
  const first = sideRun(side, parent);
  expect(first).toMatchObject({ sessionId: "main", forkSession: true, messages: [] });
  expect(sidePrompt("Why?", first)).toContain("do not continue or redo the main thread's task.\n\nWhy?");
  const later = { ...side, sessionId: "own", messages: [said("user", "Why?")] };
  expect(sideRun(later, parent)).toMatchObject({ sessionId: "own", forkSession: undefined });
  expect(sidePrompt("And?", sideRun(later, parent))).toBe("And?");
});

test("without a session to copy a side chat gets the messages as text", () => {
  const side = createSideChat(parent);
  const text = (messages: Message[]) => messages.map((message) => message.text);
  const running = { ...parent, messages: [said("user", "Build it"), said("assistant", "On it")] };
  expect(sideRun(side, running).sessionId).toBeUndefined();
  expect(text(sideRun(side, running).messages)).toEqual(["Build it", "On it"]);
  expect(sideRun({ ...side, provider: "codex" }, parent).sessionId).toBeUndefined();
  // Changed permissions drop the session. What was said here must not get lost with it.
  const own = { ...side, messages: [said("user", "Why?"), said("assistant", "Because.", 9)] };
  expect(sideRun(own, parent).sessionId).toBeUndefined();
  expect(text(sideRun(own, parent).messages)).toEqual([
    "Build it",
    "Done.",
    "Now test it",
    "Why?",
    "Because.",
  ]);
});

test("lists used side chats of one thread and hands their answers over", () => {
  const blank = createSideChat(parent);
  const old = {
    ...blank,
    id: "old",
    title: "Tags",
    updated: 1,
    messages: [said("user", "What is a tag?")],
  };
  const latest = { ...old, id: "latest", updated: 2 };
  const other = { ...old, id: "other", parent: "another" };
  expect(sideChatsOf([blank, old, other, latest, parent], parent.id).map(({ id }) => id)).toEqual([
    "latest",
    "old",
  ]);
  expect(sideResult(old)).toBeUndefined();
  expect(
    sideResult({
      ...old,
      messages: [...old.messages, said("error", "Offline"), said("assistant", "A label.", 3)],
    }),
  ).toEqual({ name: "Side chat · Tags", text: "Question:\nWhat is a tag?\n\nAnswer:\nA label." });
});
