import { expect, test } from "bun:test";
import { recall, sentPrompts, type Recalled } from "./history";

test("prompts are what the user sent, steers included, without repeats", () => {
  expect(
    sentPrompts([
      { role: "user", text: "First" },
      {
        role: "assistant",
        text: "Done",
        workMessages: [
          { stepIndex: 0, text: "Looking" },
          { stepIndex: 1, text: "Only the tests", steer: true },
        ],
      },
      { role: "user", text: "Again\n" },
      { role: "error", text: "Stopped" },
      { role: "user", text: "Again" },
    ]),
  ).toEqual(["First", "Only the tests", "Again"]);
});

test("the arrows walk through the prompts and back to an empty box", () => {
  const prompts = ["one", "two"];
  let at: Recalled | undefined;
  const seen: (string | undefined)[] = [];
  let draft = "";
  for (const by of [-1, -1, -1, 1, 1] as const) {
    const next = recall(prompts, by, draft, at);
    seen.push(next?.text);
    if (next) [at, draft] = [next, next.text];
  }
  expect(seen).toEqual(["two", "one", undefined, "two", ""]);
  expect(recall(prompts, 1, "", at)).toBeUndefined();
  expect(recall(prompts, -1, "", at)?.text).toBe("two");
});

test("a draft is never replaced, nor a recalled prompt once it was changed", () => {
  expect(recall(["one"], -1, "My draft")).toBeUndefined();
  expect(recall(["one", "two"], -1, "two!", { index: 1, text: "two" })).toBeUndefined();
  expect(recall([], -1, "")).toBeUndefined();
});
