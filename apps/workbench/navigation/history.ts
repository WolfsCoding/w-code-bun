import { useState } from "react";
import { issueKey, type IssueRef } from "../../../packages/issues/types";
import { samePull, type PullRef } from "../../../packages/pulls/model";
import type { Page } from "../app/state";

/** A thread, or a page over it and what is open there. */
export type Place = { thread: string } & (
  | { page?: undefined }
  | { page: Extract<Page, "Pull Requests">; pull: PullRef | null }
  | { page: Extract<Page, "Issues">; issue?: IssueRef }
);
export type Visits = { places: Place[]; at: number };

export function samePlace(a: Place, b: Place) {
  if (a.thread !== b.thread) return false;
  if (a.page === "Pull Requests" && b.page === "Pull Requests")
    return a.pull && b.pull ? samePull(a.pull, b.pull) : a.pull === b.pull;
  if (a.page === "Issues" && b.page === "Issues")
    return a.issue && b.issue ? issueKey(a.issue) === issueKey(b.issue) : a.issue === b.issue;
  return a.page === b.page;
}

export function visit(visits: Visits, here: Place): Visits {
  const { places, at } = visits;
  if (at >= 0 && samePlace(places[at], here)) return visits;
  const next = [...places.slice(0, at + 1), here].slice(-100);
  return { places: next, at: next.length - 1 };
}

/** The next place in a direction that is not on screen and whose thread is still there. */
export function step({ places, at }: Visits, by: 1 | -1, there: (thread: string) => boolean) {
  for (let i = at + by; i >= 0 && i < places.length; i += by)
    if (!samePlace(places[i], places[at]) && there(places[i].thread)) return i;
}

export function useHistory(
  here: Place | undefined,
  there: (thread: string) => boolean,
  go: (place: Place) => void,
) {
  const [saved, save] = useState<Visits>({ places: [], at: -1 });
  const visits = here ? visit(saved, here) : saved;
  if (visits !== saved) save(visits);
  function target(by: 1 | -1) {
    const next = step(visits, by, there);
    if (next === undefined) return;
    return () => {
      save({ ...visits, at: next });
      go(visits.places[next]);
    };
  }
  return { back: target(-1), forward: target(1) };
}
