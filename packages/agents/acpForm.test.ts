import { expect, test } from "bun:test";
import { readForm } from "./acpForm";

const titled = (values: Record<string, string>) =>
  Object.entries(values).map(([value, title]) => ({ const: value, title }));

test("a choice and the text field beside it are one question", () => {
  const form = readForm(
    {
      type: "object",
      properties: {
        q10: { type: "string", title: "Which color?", enum: ["red", "blue"] },
        q2: {
          type: "array",
          title: "Parts",
          description: "Which parts?",
          items: { anyOf: titled({ "1": "Search", "2": "Search, fast" }) },
        },
        q2_custom: { type: "string", description: "Type your own answer" },
        q1: { type: "string", title: "Which store?", oneOf: titled({ "1": "SQLite", "2": "Files" }) },
        q1_other: { type: "string" },
      },
    },
    "The agent has questions",
  )!;
  expect(form.questions).toEqual([
    {
      question: "The agent has questions\n\nWhich store?",
      options: [{ label: "SQLite" }, { label: "Files" }],
      optional: true,
    },
    {
      header: "Parts",
      question: "Which parts?",
      options: [{ label: "Search" }, { label: "Search, fast" }],
      multiSelect: true,
      optional: true,
    },
    {
      question: "Which color?",
      options: [{ label: "red" }, { label: "blue" }],
      optional: true,
      closed: true,
    },
  ]);
  const [store, parts, color] = form.questions.map(({ question }) => question);
  expect(form.content({ [store]: "Files", [parts]: "Search, fast, Search", [color]: "red" })).toEqual({
    q1: "2",
    q2: ["2", "1"],
    q10: "red",
  });
  expect(form.content({ [store]: "Postgres, please", [parts]: "Search, and the menu" })).toEqual({
    q1_other: "Postgres, please",
    q2: ["1"],
    q2_custom: "and the menu",
  });
  expect(form.content({ [color]: "green" })).toBeUndefined();
});

test("answers have the type of their field, and a required one is needed", () => {
  const form = readForm(
    {
      properties: {
        port: { type: "integer", description: "Which port?" },
        safe: { type: "boolean", description: "Which port?" },
        note: { type: "string", description: "Anything else?" },
      },
      required: ["port", "safe"],
    },
    "Which port?",
  )!;
  const [port, safe, note] = form.questions.map(({ question }) => question);
  expect([port, safe, note]).toEqual(["Which port? (a whole number)", "Which port?", "Anything else?"]);
  expect(form.questions.map(({ optional }) => optional === true)).toEqual([false, false, true]);
  expect(form.content({ [port]: "8080", [safe]: "No" })).toEqual({ port: 8080, safe: false });
  expect(form.content({ [port]: "80.5", [safe]: "No" })).toBeUndefined();
  expect(form.content({ [port]: "80" })).toBeUndefined();
});

test("options that read the same are told apart, and a form with an unknown part is not asked", () => {
  const same = { a: { type: "string", oneOf: titled({ x: "Same", y: "Same" }) } };
  const form = readForm({ properties: same, required: ["a"] }, "Pick one")!;
  expect(form.questions[0].options).toEqual([{ label: "Same (x)" }, { label: "Same (y)" }]);
  expect(form.content({ "Pick one": "Same (y)" })).toEqual({ a: "y" });
  expect(readForm({ properties: { a: { type: "object" } } }, "Pick one")).toBeUndefined();
  expect(readForm({}, "Go on?")).toMatchObject({ questions: [] });
});
