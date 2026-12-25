import { expect, test } from "bun:test";
import { defaults, type PullPage } from "../../../packages/pulls/model";
import { merge, readMore, readPlaces, type Place } from "./places";

type Row = [number: number, updated: string, comments?: number];
/** A project whose list has these pages. A string is the reason it has none. */
const place = (name: string, repository: string, pages: Row[][] | string) =>
  ({
    name,
    project: name,
    async call(_: string, __: object, after: string | null): Promise<PullPage> {
      if (typeof pages === "string") throw Error(pages);
      const at = Number(after ?? 0);
      return {
        repository,
        service: "GitHub",
        total: pages.flat().length,
        next: at + 1 < pages.length ? String(at + 1) : null,
        rows: pages[at].map(([number, updatedAt, comments]) => ({
          repository,
          number,
          title: "",
          url: repository + number,
          state: "open",
          draft: false,
          author: "kai",
          updatedAt,
          createdAt: "2026-01-0" + number,
          comments,
          labels: [],
          review: null,
          checks: null,
          conflicts: false,
        })),
      };
    },
  }) as unknown as Place;
const names = (rows: ReturnType<typeof merge>) => rows.map((row) => `${row.project}${row.number}`);

test("merges projects and holds back what a next page could still go above", async () => {
  const a = place("a", "x/a", [
    [
      [1, "2026-09-01"],
      [2, "2026-05-01"],
    ],
    [[3, "2026-04-01"]],
  ]);
  const b = place("b", "x/b", [
    [
      [4, "2026-08-01"],
      [5, "2026-04-15"],
    ],
  ]);
  const first = await readPlaces([a, b], defaults);
  expect(names(merge(first, "updated"))).toEqual(["a1", "b4", "a2"]);
  const all = await readMore(first, defaults);
  expect(names(merge(all, "updated"))).toEqual(["a1", "b4", "a2", "b5", "a3"]);
  expect(names(merge(all, "oldest"))).toEqual(["a1", "a2", "a3", "b4", "b5"]);
});
test("sorts by comments across projects", async () => {
  const listing = await readPlaces(
    [
      place("a", "x/a", [[[1, "2026-09-01", 2]]]),
      place("b", "x/b", [
        [
          [2, "2026-01-01", 7],
          [3, "2026-02-01"],
        ],
      ]),
    ],
    defaults,
  );
  expect(names(merge(listing, "comments"))).toEqual(["b2", "a1", "b3"]);
});
test("lists a repository once and names the projects that have no list", async () => {
  const listing = await readPlaces(
    [
      place("a", "x/a", [[[1, "2026-09-01"]]]),
      place("copy", "X/A", [[[1, "2026-09-01"]]]),
      place("notes", "", "No Git origin found."),
    ],
    defaults,
  );
  expect(names(merge(listing, "updated"))).toEqual(["a1"]);
  expect(listing.failed).toEqual([{ name: "notes", reason: "No Git origin found." }]);
  await expect(readPlaces([place("notes", "", "No Git origin found.")], defaults)).rejects.toThrow(
    "No Git origin found.",
  );
});
