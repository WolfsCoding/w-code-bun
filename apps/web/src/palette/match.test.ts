import { expect, test } from "bun:test";
import { classOf, matchFields, parseQuery, spansOf } from "./match";

const quality = (text: string, query: string) =>
  matchFields([{ text, weight: 1 }], parseQuery(query))?.quality ?? 0;
const marked = (text: string, query: string) =>
  spansOf(text, parseQuery(query)).map(({ start, end }) => text.slice(start, end));

test("the whole name comes before the words as typed, words apart and the inside of words", () => {
  const order = [
    "Toggle Terminal",
    "Close toggle terminal",
    "Toggle terminals",
    "Toggle a terminal",
  ].map((text) => quality(text, "toggle terminal"));
  expect(order).toEqual(order.toSorted((a, b) => b - a));
  expect(order.at(-1)).toBeGreaterThan(quality("Untoggled preterminals", "toggle terminal"));
  expect(classOf(quality("Settings", "settings"))).toBeGreaterThan(
    classOf(quality("Open settings", "settings")),
  );
});

test("every word has to match, in any order and any field", () => {
  expect(quality("Show Pull Requests", "requests show")).toBeGreaterThan(0);
  expect(quality("Show Pull Requests", "requests hide")).toBe(0);
  const fields = [
    { text: "Fix the login", weight: 1 },
    { text: "orbit", weight: 0.25, label: "Project" },
  ];
  expect(matchFields(fields, parseQuery("orbit login"))?.why).toBeUndefined();
  expect(matchFields(fields, parseQuery("orbit"))?.why).toMatchObject({
    field: { label: "Project" },
    spans: [{ start: 0, end: 5 }],
  });
});

test("short words only match where a word starts, and camel case starts one", () => {
  expect(quality("Toggle browser", "gg")).toBe(0);
  expect(quality("Toggle browser", "br")).toBeGreaterThan(0);
  expect(quality("useMessageHits", "hits")).toBe(1.0);
  expect(marked("Bring a big br", "br")).toEqual(["Br", "br"]);
});

test("quotes ask for the words as they stand", () => {
  expect(quality("Go to File", '"to file"')).toBeGreaterThan(0);
  expect(quality("File to go", '"to file"')).toBe(0);
  expect(quality("Go to Files", '"to file"')).toBe(0);
  expect(marked("Go to File", '"to file"')).toEqual(["to File"]);
});

test("characters that get longer in lower case do not move the marks", () => {
  expect(marked("İstanbul İzmir trip", "trip")).toEqual(["trip"]);
});

test("accents do not have to be typed, or typed the same way", () => {
  expect(marked("Die Lösung für Zoë", "losung")).toEqual(["Lösung"]);
  expect(marked("Die Lösung für Zoë", "Lo\u0308sung zoe")).toEqual(["Lösung", "Zoë"]);
  expect(marked("Die Losung", "lösung")).toEqual(["Losung"]);
});

test("languages written without spaces match in the middle of a text", () => {
  expect(quality("検索を改善する", "改善")).toBeGreaterThan(0);
});

test("hidden texts need the start of a word", () => {
  const fields = [
    { text: "Glass opacity", weight: 1 },
    { text: "transparency blur", weight: 0.4, hidden: true },
  ];
  expect(matchFields(fields, parseQuery("transp"))).toMatchObject({ spans: [], why: undefined });
  expect(matchFields(fields, parseQuery("parency"))).toBeUndefined();
});

test("nothing matches an empty query", () => {
  expect(quality("Anything", "  ")).toBe(0);
  expect(quality("Anything", '""')).toBe(0);
});
