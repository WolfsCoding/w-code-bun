import { useSyncExternalStore } from "react";
import type { LineComment, PullRef } from "../../../packages/pulls/model";

// What was written on a pull request but not sent. It stays on this computer until then, also over
// a reload. It lives outside React so that typing does not draw a long diff again.
export type DraftLine = LineComment & { id: string };
type Saved = {
  /** Unsent text by the place it was typed. */
  texts: Record<string, string>;
  /** Comments that wait for the review, and the commit whose lines they name. */
  pending: { sha?: string; lines: DraftLine[] };
};
const drafts = new Map<string, Saved>();
const listeners = new Set<() => void>();

export const draftKey = ({ host, repository, number }: PullRef) =>
  "w-code-review:" + (host ? host + "/" : "") + repository.toLowerCase() + "#" + number;

function saved(key: string): Saved {
  const known = drafts.get(key);
  if (known) return known;
  let draft: Saved = { texts: {}, pending: { lines: [] } };
  try {
    draft = { ...draft, ...JSON.parse(localStorage.getItem(key) ?? "{}") };
  } catch {}
  drafts.set(key, draft);
  return draft;
}
function change(key: string, patch: Partial<Saved>) {
  const next = { ...saved(key), ...patch };
  drafts.set(key, next);
  if (next.pending.lines.length || Object.keys(next.texts).length)
    localStorage.setItem(key, JSON.stringify(next));
  else localStorage.removeItem(key);
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useDraftText = (key: string, name: string) =>
  useSyncExternalStore(subscribe, () => saved(key).texts[name] ?? "");
export const usePending = (key: string) => useSyncExternalStore(subscribe, () => saved(key).pending);
export const draftText = (key: string, name: string) => saved(key).texts[name] ?? "";

export function writeDraft(key: string, name: string, text: string) {
  const { [name]: _, ...texts } = saved(key).texts;
  change(key, { texts: text ? { ...texts, [name]: text } : texts });
}
export function addLine(key: string, sha: string, line: LineComment) {
  const { lines } = saved(key).pending;
  change(key, { pending: { sha, lines: [...lines, { ...line, id: crypto.randomUUID() }] } });
}
export function removeLine(key: string, id: string) {
  const { sha, lines } = saved(key).pending;
  change(key, { pending: { sha, lines: lines.filter((line) => line.id !== id) } });
}
export function clearReview(key: string) {
  writeDraft(key, "summary", "");
  change(key, { pending: { lines: [] } });
}
