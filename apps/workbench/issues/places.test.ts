import { expect, test } from "bun:test";
import { defaultFilters, type IssuePage } from "../../../packages/issues/types";
import { merge, readMore, readPlaces, type Place } from "./places";

type Row = [number: number, updated: string];
/** A project whose list has these pages. A string is the reason it has none. */
function place(name: string, repository: string, pages: Row[][] | string) {
  const asked: (string | null)[] = [];
  const list = async (_: string, __: object, after: string | null): Promise<IssuePage> => {
    asked.push(after);
    if (typeof pages === "string") throw Error(pages);
    const at = Number(after ?? 0);
    return {
      repository,
      service: "GitHub",
      creates: true,
      next: at + 1 < pages.length ? String(at + 1) : null,
      rows: pages[at].map(([number, updatedAt]) => ({
        repository,
        number,
        title: "",
        url: "",
        state: "OPEN",
        stateReason: null,
        author: "",
        createdAt: "2026-01-0" + (number % 10),
        closedAt: null,
        updatedAt,
        labels: [],
        assignees: [],
        commentCount: 0,
      })),
    };
  };
  return { asked, place: { ws: { name, project: name, call: list } } as unknown as Place };
}
const names = ({ rows }: ReturnType<typeof merge>) =>
  rows.map((row) => `${row.project ?? ""}:${row.number}`);

test("merges projects by date and holds back what a next page could still go above", async () => {
  const a = place("a", "x/a", [
    [
      [1, "2026-09"],
      [2, "2026-05"],
    ],
    [
      [3, "2026-04"],
      [4, "2026-01"],
    ],
  ]);
  const b = place("b", "x/b", [
    [
      [1, "2026-08"],
      [2, "2026-02"],
    ],
  ]);
  let listing = await readPlaces([a.place, b.place], defaultFilters);
  expect(merge(listing, "updated")).toMatchObject({ more: true });
  // b:2 waits, because the next page of a holds newer ones.
  expect(names(merge(listing, "updated"))).toEqual(["a:1", "b:1", "a:2"]);
  listing = await readMore(listing, defaultFilters);
  expect(names(merge(listing, "updated"))).toEqual(["a:1", "b:1", "a:2", "a:3", "b:2", "a:4"]);
  expect(merge(listing, "updated").more).toBe(false);
  expect(names(merge(listing, "created"))[0]).toBe("a:4");
  expect(b.asked).toEqual([null]);

  // A refresh reads each project as far as before.
  a.asked.length = 0;
  listing = await readPlaces([a.place, b.place], defaultFilters, listing);
  expect(a.asked).toEqual([null, "1"]);
  expect(merge(listing, "updated").rows).toHaveLength(6);
});

test("lists a repository once and names the projects it could not read", async () => {
  const places = [
    place("a", "x/a", [[[1, "2026-09"]]]),
    place("copy", "X/a", [[[1, "2026-09"]]]),
    place("notes", "", "No Git origin found."),
  ].map((item) => item.place);
  const listing = await readPlaces(places, defaultFilters);
  expect(names(merge(listing, "updated"))).toEqual(["a:1"]);
  expect(listing.failed).toEqual([{ name: "notes", reason: "No Git origin found." }]);
  // On its own, a project fails as a whole.
  await expect(readPlaces([places[2]], defaultFilters)).rejects.toThrow("No Git origin found.");
});
