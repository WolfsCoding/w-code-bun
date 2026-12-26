import { samePull, type PullFilters, type PullPage, type PullRow } from "@w-code/pulls/model";
import type { Workspace } from "../app/workspace";

/** A project whose pull requests are listed. */
export type Place = Pick<Workspace, "name" | "project" | "call">;
export type Part = { place: Place; page: PullPage };
export type Listing = {
  parts: Part[];
  /** Projects without a list, with the reason. */
  failed: { name: string; reason: string }[];
};

type Scope = Pick<PullPage, "host" | "repository">;
const sameScope = (a: Scope, b: Scope) => samePull({ ...a, number: 0 }, { ...b, number: 0 });
export const partOf = (listing: Listing | undefined, scope: Scope) =>
  listing?.parts.find(({ page }) => sameScope(page, scope));

/** What the host still has of these lists. It shows at once, until the services answer. */
export async function readLast(places: Place[], filters: PullFilters): Promise<Listing | undefined> {
  const pages = await Promise.all(
    places.map((place) => place.call("lastPulls", filters).catch(() => null)),
  );
  const listing: Listing = { parts: [], failed: [] };
  for (const [at, page] of pages.entries())
    if (page?.rows.length && !partOf(listing, page)) listing.parts.push({ place: places[at], page });
  return listing.parts.length ? listing : undefined;
}
export async function readPlaces(places: Place[], filters: PullFilters): Promise<Listing> {
  const found: (Part | Listing["failed"][number])[] = [];
  const queue = [...places.entries()];
  async function work() {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [at, place] = next;
      try {
        found[at] = { place, page: await place.call("pulls", filters, null) };
      } catch (error) {
        if (places.length === 1) throw error;
        found[at] = {
          name: place.name,
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    }
  }
  // Each list can start a command, and a browser only opens six connections to the host.
  await Promise.all([work(), work(), work(), work()]);
  const listing: Listing = { parts: [], failed: [] };
  for (const item of found)
    if ("reason" in item) listing.failed.push(item);
    // Two projects can be checkouts of one repository.
    else if (!partOf(listing, item.page)) listing.parts.push(item);
  return listing;
}
export async function readMore(listing: Listing, filters: PullFilters): Promise<Listing> {
  const parts = await Promise.all(
    listing.parts.map(async ({ place, page }): Promise<Part> => {
      if (!page.next) return { place, page };
      const more = await place.call("pulls", filters, page.next);
      if (!sameScope(page, more)) return { place, page: more };
      const rows = new Map([...page.rows, ...more.rows].map((row) => [row.number, row]));
      return { place, page: { ...more, rows: [...rows.values()] } };
    }),
  );
  return { ...listing, parts };
}

/** How far up a row belongs. */
function rank(row: PullRow, sort: PullFilters["sort"]) {
  if (sort === "comments") return row.comments ?? 0;
  const date = Date.parse((sort !== "updated" && row.createdAt) || row.updatedAt);
  return sort === "oldest" ? -date : date;
}
/**
 * One list in the order of `sort`. It ends where a project with more pages was read to, because a
 * pull request on its next page could belong above anything further down.
 */
export function merge({ parts }: Listing, sort: PullFilters["sort"]) {
  const rows = parts.flatMap(({ place, page }) =>
    page.rows.map((row): PullRow => ({ ...row, project: place.project })),
  );
  if (parts.length === 1) return rows;
  const reached = Math.max(
    ...parts.map(({ page }) =>
      page.next && page.rows.length ? Math.min(...page.rows.map((row) => rank(row, sort))) : -Infinity,
    ),
  );
  return rows
    .filter((row) => rank(row, sort) >= reached)
    .toSorted((a, b) => rank(b, sort) - rank(a, sort) || a.url.localeCompare(b.url));
}
