import {
  issueKey,
  issueScope,
  sameScope,
  type IssueFilters,
  type IssuePage,
  type IssueRow,
  type IssueScope,
} from "@w-code/issues/types";
import type { Workspace } from "../app/workspace";

/** One project's issues: those its origin names, or the team or project chosen in their place. */
export type Place = { ws: Pick<Workspace, "name" | "project" | "call">; scope?: IssueScope };
export type Part = { place: Place; page: IssuePage; pages: number };
export type Listing = {
  parts: Part[];
  /** Projects without a list, with the reason. */
  failed: { name: string; reason: string }[];
};

const read = ({ ws, scope }: Place, filters: IssueFilters, after: string | null = null) =>
  ws.call("issueList", filters, after, scope);
function append(page: IssuePage, more: IssuePage): IssuePage {
  if (!sameScope(page, more)) throw Error("Repository changed. Refresh issues.");
  const seen = new Set(page.rows.map((row) => row.number));
  return { ...more, rows: [...page.rows, ...more.rows.filter((row) => !seen.has(row.number))] };
}

/** What the host still has of these lists. It shows at once, until the trackers answer. */
export async function readLast(places: Place[], filters: IssueFilters): Promise<Listing | undefined> {
  const pages = await Promise.all(
    places.map(({ ws, scope }) => ws.call("lastIssues", filters, scope).catch(() => null)),
  );
  const parts: Part[] = [];
  for (const [at, page] of pages.entries())
    if (page?.rows.length && !parts.some((part) => sameScope(part.page, page)))
      parts.push({ place: places[at], page, pages: 1 });
  return parts.length ? { parts, failed: [] } : undefined;
}

/** Reads every place again, each as far as it was read before. */
export async function readPlaces(places: Place[], filters: IssueFilters, before?: Listing) {
  const found: (Part | { name: string; reason: string } | undefined)[] = [];
  const queue = [...places.entries()];
  async function work() {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [at, place] = next;
      const wanted =
        before?.parts.find(
          (part) =>
            part.place.ws.project === place.ws.project &&
            (!place.scope
              ? !part.place.scope
              : !!part.place.scope && sameScope(place.scope, part.place.scope)),
        )?.pages ?? 1;
      try {
        let page = await read(place, filters);
        let pages = 1;
        for (; pages < wanted && page.next; pages++)
          page = append(page, await read(place, filters, page.next));
        found[at] = { place, page, pages };
      } catch (error) {
        if (places.length === 1) throw error;
        found[at] = {
          name: place.ws.name,
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    }
  }
  // Each list can start a command, and a browser only opens six connections to the host.
  await Promise.all([work(), work(), work(), work()]);
  const listing: Listing = { parts: [], failed: [] };
  for (const item of found)
    if (item && "reason" in item) listing.failed.push(item);
    // Two projects can be checkouts of one repository, or show the same team.
    else if (item && !listing.parts.some(({ page }) => sameScope(page, item.page)))
      listing.parts.push(item);
  return listing;
}
export async function readMore(listing: Listing, filters: IssueFilters): Promise<Listing> {
  const parts = await Promise.all(
    listing.parts.map(async (part) => {
      const { place, page, pages } = part;
      if (!page.next) return part;
      return { place, page: append(page, await read(place, filters, page.next)), pages: pages + 1 };
    }),
  );
  return { ...listing, parts };
}

/**
 * One list, newest first. It ends where a place with more pages was read to, because an issue on
 * its next page could belong above anything older.
 */
export function merge({ parts }: Listing, order: IssueFilters["order"]) {
  const more = parts.some(({ page }) => page.next);
  const all = parts.flatMap(({ place, page }) =>
    page.rows.map((row): IssueRow => ({ ...row, project: place.ws.project })),
  );
  if (parts.length === 1) return { rows: all, more };
  const date = (row: IssueRow) => (order === "created" ? row.createdAt : row.updatedAt);
  const reached = parts
    .filter(({ page }) => page.next && page.rows.length)
    .map(({ page }) => page.rows.map(date).toSorted()[0])
    .toSorted()
    .at(-1);
  const rows = all
    .filter((row) => !reached || date(row) >= reached)
    .toSorted((a, b) => date(b).localeCompare(date(a)) || issueKey(a).localeCompare(issueKey(b)));
  return { rows, more };
}
export const placeOf = (ws: Place["ws"], source?: IssueScope): Place => ({
  ws,
  ...(source && { scope: issueScope(source) }),
});
