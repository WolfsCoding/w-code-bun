import { expect, test } from "bun:test";
import { closeQuestion } from "./closeQuestion";

test("a close asks only when it ends running work", () => {
  expect(closeQuestion(0, 0)).toBeUndefined();
  expect(closeQuestion(1, 0)?.detail).toBe("1 agent is still running. Closing the window stops it.");
  expect(closeQuestion(0, 2)?.detail).toBe(
    "2 terminals are still running. Closing the window stops them.",
  );
  expect(closeQuestion(2, 1)?.detail).toBe(
    "2 agents and 1 terminal are still running. Closing the window stops them.",
  );
});
