import { expect, test } from "bun:test";
import type { Message, Todo } from "../../../packages/protocol";
import { createThread } from "../app/state";
import { agentOf, moved, needsYou, promptOf } from "./model";

const todo = (id: string, patch: Partial<Todo> = {}): Todo => ({
  id,
  title: id,
  status: "open",
  createdAt: 0,
  ...patch,
});
const ids = (todos: readonly Todo[], status: Todo["status"]) =>
  todos.filter((item) => item.status === status).map(({ id }) => id);

test("a todo lands where it is dropped, at the end otherwise, and first once done", () => {
  let todos = [todo("a"), todo("b"), todo("c")];
  todos = moved(todos, "c", "open", "a");
  expect(ids(todos, "open")).toEqual(["c", "a", "b"]);
  todos = moved(todos, "c", "open");
  expect(ids(todos, "open")).toEqual(["a", "b", "c"]);
  todos = moved(todos, "a", "open", "a");
  expect(ids(todos, "open")).toEqual(["a", "b", "c"]);
  todos = moved(moved(todos, "b", "done"), "a", "done");
  expect(ids(todos, "done")).toEqual(["a", "b"]);
  expect(ids(todos, "open")).toEqual(["c"]);
});

test("only a new status restarts the clock and drops what blocked the todo", () => {
  const start = [todo("a", { status: "blocked", blockedBy: "API key", movedAt: 5 }), todo("b")];
  expect(moved(start, "a", "blocked", undefined, 9)[1]).toEqual(start[0]);
  expect(moved(start, "a", "doing", undefined, 9)[1]).toEqual(
    todo("a", { status: "doing", movedAt: 9 }),
  );
});

test("a todo needs the user when its agent asks, or stops while the todo is in progress", () => {
  const says = (busy: string | undefined, ...messages: Message[]) =>
    agentOf({ ...createThread("codex", { project: "p" }), messages }, busy);
  const asks = (status: Todo["status"], agent: ReturnType<typeof says>) =>
    needsYou(todo("a", { status }), agent);
  const reply: Message = { role: "assistant", text: "Fixed." };
  expect(asks("review", says("Needs approval", reply))).toBe(true);
  expect(asks("doing", says("Working…", reply))).toBe(false);
  expect(asks("doing", says(undefined))).toBe(false);
  expect(asks("doing", says(undefined, reply))).toBe(true);
  expect(asks("review", says(undefined, reply))).toBe(false);
  expect(asks("doing", says(undefined, { role: "error", text: "Rate limit" }))).toBe(true);
  expect(asks("doing", says(undefined, { role: "error", text: "Stopped" }))).toBe(false);
  expect(asks("done", says("Waiting for input", reply))).toBe(false);
});

test("a thread starts with the title, the notes and the steps that are left", () => {
  expect(promptOf(todo("Fix login", { notes: " It loops. \n" }))).toBe("Fix login\n\nIt loops.");
  expect(promptOf(todo(" ", { notes: "" }))).toBe("Untitled");
  const steps = [
    { id: "1", text: "Find it", done: true },
    { id: "2", text: "Fix it", done: false },
    { id: "3", text: "Test it", done: false },
  ];
  expect(promptOf(todo("Fix login", { steps }))).toBe("Fix login\n\n- Fix it\n- Test it");
});
