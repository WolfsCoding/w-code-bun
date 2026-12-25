import { expect, test } from "bun:test";
import type { Message } from "./index";
import { handoff, promptFor, workOf } from "./handoff";
import { CONTINUE_PROMPT } from "./transcript";

const user = (text: string): Message => ({ role: "user", text });
const reply = (text: string, more: Partial<Message> = {}): Message => ({
  role: "assistant",
  text,
  ...more,
});
const ran = (detail: string, output: string, exitCode = 0) =>
  ({ id: detail, name: "Bash", detail, output, exitCode, status: "completed" }) as const;
const size = (text: string) => new TextEncoder().encode(text).length;

test("a short conversation is handed over whole, in the order it happened", () => {
  const text = handoff([
    user("Fix the login"),
    reply("Fixed.", {
      steps: [
        ran("bun test", "1 fail", 1),
        {
          id: "e",
          name: "Edit",
          status: "completed",
          changes: [{ path: "src/login.ts", kind: "edit" }],
        },
      ],
      workMessages: [
        { stepIndex: 0, text: "I run the tests first.", commentary: true },
        { stepIndex: 1, text: "Keep the old API", steer: true },
      ],
    }),
    { role: "error", text: "Stopped" },
  ]);
  expect(text.split("\n\n").slice(1)).toEqual([
    "user: Fix the login",
    "assistant: I run the tests first.",
    "command (exit code 1): bun test\n1 fail",
    "user: Keep the old API",
    "changed files: src/login.ts",
    "assistant: Fixed.",
    "error: Stopped",
  ]);
  expect(text).not.toContain("Left out");
});

test("a long conversation keeps its first request, its end and the last command", () => {
  const messages = [user("The goal"), reply("Started.")];
  for (let i = 0; i < 100; i++) messages.push(user(`Step ${i} ` + "x".repeat(1500)), reply("ok " + i));
  messages.splice(40, 0, reply("Checked.", { steps: [ran("bun run build", "built")] }));
  const text = handoff(messages, "thread-1");
  expect(size(text)).toBeLessThan(66_000);
  expect(text).toContain("user: The goal");
  expect(text).toContain("user: Step 99 ");
  expect(text).not.toContain("user: Step 20 ");
  expect(text).toContain("command (exit code 0): bun run build\nbuilt");
  expect(text).toMatch(/Left out for length, whole or in part: messages \d+/);
  expect(text).toContain('read_thread, call it with thread "thread-1"');
});

test("what is left out is named by the index read_thread uses", () => {
  const long = "é".repeat(40_000);
  const text = handoff([
    user("Old"),
    { ...user("Goal"), fresh: true },
    reply(long),
    user("Next"),
    reply("Done."),
  ]);
  expect(text).toContain("whole or in part: messages 2.");
  expect(text).toContain("… The middle is left out …");
  expect(text).not.toContain("Old");
});

test("a message that only goes on or compacts does not take the place of the request", () => {
  const filler = Array.from({ length: 60 }, (_, i) => reply(i + "y".repeat(3000)));
  const text = handoff([user("/compact"), user("The real goal"), ...filler, user(CONTINUE_PROMPT)]);
  expect(text).toContain("user: The real goal");
});

test("a command's output is cut to its end and stays valid text", () => {
  const [work] = workOf(reply("", { steps: [ran("ls", "😀".repeat(1500) + "x")] }));
  expect(work).toEndWith("😀x");
  expect(work.length).toBeLessThan(2100);
  expect(handoff([reply("", { steps: [ran("ls", "😀".repeat(1500) + "x")] })]).isWellFormed()).toBe(
    true,
  );
});

test("only a thread without a session sends its conversation along", () => {
  const messages = [user("Before"), reply("Yes")];
  expect(promptFor({ messages, sessionId: "session" }, "Go")).toBe("Go");
  expect(promptFor({ messages, fresh: true }, "Go")).toBe("Go");
  expect(promptFor({ messages: [] }, "Go")).toBe("Go");
  expect(promptFor({ messages }, "Go")).toEndWith("assistant: Yes\n\nCurrent request:\nGo");
});
