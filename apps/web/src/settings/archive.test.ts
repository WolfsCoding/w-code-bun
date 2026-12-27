import { expect, test } from "bun:test";
import { archiveGroups, type ArchiveItem } from "./archive";

const orbit = { id: "orbit", name: "Orbit", root: "C:\\Users\\ada\\work\\nightly" };
const comet = { id: "comet", name: "Comet", root: "/home/ada/projects/comet" };
function item(id: string, title: string, archivedAt: number, project = orbit): ArchiveItem {
  return {
    id,
    title,
    archivedAt,
    updated: 1,
    project: project.id,
    original: project.id,
    machine: "",
    key: id,
    label: "Local",
    readOnly: false,
    stored: false,
  };
}
const rows = [
  item("a", "Fix café search", 10),
  { ...item("b", "Fix search filters", 11), branch: "release/blue" },
  item("c", "Fix search sorting", 11),
  item("d", "Fix searhc sorting", 10),
  item("e", "Fix searhc sorting", 10, comet),
];
const results = (query: string) =>
  archiveGroups([orbit, comet], rows, query).flatMap((group) =>
    group.threads.map((thread) => thread.id),
  );

test("archive search keeps project order, newest first and breaks ties by id", () => {
  expect(results("")).toEqual(["c", "b", "d", "a", "e"]);
  expect(results("orbit")).toEqual(["c", "b", "d", "a"]);
  expect(results("work/nightly")).toEqual(["c", "b", "d", "a"]);
  expect(results("ada")).toEqual([]);
  expect(results("cafe")).toEqual(["a"]);
  expect(results("blue orbit")).toEqual(["b"]);
  expect(results('"fix search"')).toEqual(["c", "b"]);
  expect(results('"search fix"')).toEqual([]);
});

test("typos are a per-project fallback and quoted phrases stay exact", () => {
  expect(results("search")).toEqual(["c", "b", "a", "e"]);
  expect(results("searhc")).toEqual(["d", "e"]);
  expect(results("fitlers")).toEqual(["b"]);
  expect(results('"fitlers"')).toEqual([]);
});

test("shared projects keep unique thread keys and match machine and checkout names", () => {
  const remote = {
    ...item("a", "Remote work", 20, comet),
    machine: "one",
    label: "Studio",
    key: "one-a",
  };
  const groups = new Map([[comet.id, orbit]]);
  const search = (query: string) =>
    archiveGroups([orbit, comet], [rows[0], remote], query, true, groups);
  expect(search("")).toHaveLength(1);
  expect(search("")[0].threads.map((thread) => thread.key)).toEqual(["one-a", "a"]);
  expect(search("studio")[0].threads).toEqual([remote]);
  expect(search("comet")[0].threads).toEqual([remote]);
  expect(search("local")[0].threads).toEqual([rows[0]]);
});
