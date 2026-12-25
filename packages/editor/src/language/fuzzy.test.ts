import { expect, test } from "bun:test";
import { fuzzy } from "./fuzzy";

const marks = (typed: string, word: string) => fuzzy(typed, word)?.marks;
const score = (typed: string, word: string) => fuzzy(typed, word)?.score ?? -1;

test("typed letters match a prefix, the words of a name, or a run inside it", () => {
  expect(marks("ser", "serve")).toEqual([0, 1, 2]);
  expect(marks("rfs", "readFileSync")).toEqual([0, 4, 8]);
  expect(marks("fsync", "readFileSync")).toEqual([4, 8, 9, 10, 11]);
  expect(marks("st", "setState")).toEqual([3, 4]);
  expect(marks("mc", "MAX_COUNT")).toEqual([0, 4]);
  expect(marks("err", "stderr")).toEqual([3, 4, 5]);
  expect(marks("", "anything")).toEqual([]);
});

test("letters scattered through a name are no match", () => {
  for (const word of ["secrets", "semver", "stderr", "FileSystemRouter", "readableStreamToArray"])
    expect(fuzzy("ser", word)).toBeUndefined();
  expect(fuzzy("x", "index")).toBeUndefined();
});

test("a prefix beats words of the name, which beat a run inside it, and case breaks ties", () => {
  expect(score("use", "useState")).toBeGreaterThan(score("use", "reUse"));
  expect(score("us", "useState")).toBeGreaterThan(score("us", "updateState"));
  expect(score("us", "updateState")).toBeGreaterThan(score("us", "focus"));
  expect(score("Map", "Map")).toBeGreaterThan(score("Map", "MapIterator"));
  expect(score("map", "map")).toBeGreaterThan(score("map", "Map"));
});
