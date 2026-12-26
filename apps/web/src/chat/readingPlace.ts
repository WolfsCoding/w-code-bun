/** The message at the top of the view, and how much of it is above. */
export type Place = { index: number; offset: number };
export const timelinePage = 80;

/** Reopening a thread must include the row the reader left at the top. */
export function initialCount(thread: string, length: number) {
  return Math.max(timelinePage, length - (placeOf(thread)?.index ?? Infinity));
}

const places = new Map<string, Place>();
export const placeOf = (thread: string) => places.get(thread);
/** Keeps where a thread was left. A thread left at its end has no place and opens there. */
export function keepPlace(thread: string, place: Place | undefined) {
  places.delete(thread);
  if (!place) return;
  places.set(thread, place);
  if (places.size > 100) places.delete(places.keys().next().value!);
}

const rows = "article[data-message]";
export function placeIn(log: Element): Place | undefined {
  const { top } = log.getBoundingClientRect();
  for (const row of log.querySelectorAll<HTMLElement>(rows)) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom > top) return { index: Number(row.dataset.message), offset: top - rect.top };
  }
}

/** Where to scroll to have a rendered message at the top, with `offset` of it above. */
export function scrollTopFor(log: Element, { index, offset }: Place) {
  const row = log.querySelector(`article[data-message="${index}"]`);
  if (!row) return;
  const { top, height } = row.getBoundingClientRect();
  return log.scrollTop + top - log.getBoundingClientRect().top + Math.min(offset, height);
}
