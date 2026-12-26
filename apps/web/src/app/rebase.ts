import type { State, Thread } from "@w-code/contracts";
import { mergeMessages, ownStateFields, ownThreadFields } from "@w-code/contracts/sync";

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

function overlay<T extends object>(saved: T, mine: Partial<T>, fields: Iterable<string>, before?: T): T {
  let next = saved;
  for (const key of fields) {
    const field = key as keyof T;
    const value = mine[field];
    if (before && same(before[field], value)) continue;
    if (next === saved) next = { ...saved };
    if (value === undefined) delete next[field];
    else next[field] = value;
  }
  return next;
}

function edited<T extends object>(before: T, saved: T, mine: T) {
  if (before === mine) return saved;
  return overlay(saved, mine, new Set([...Object.keys(before), ...Object.keys(mine)]), before);
}

/** Rebuild the page baseline, then replay only edits made since its last successful exchange. */
export function rebase(base: State, saved: State) {
  const { threads: known, ...before } = base;
  const { threads: fresh, ...shared } = saved;
  const old = new Map(known.map((thread) => [thread.id, thread]));
  const other = new Map<string, Thread>();
  const blank: Partial<Thread> = { draft: "", tabs: [], active: "" };
  for (const thread of fresh) {
    const prior = old.get(thread.id);
    if (!prior && !thread.messages.length && thread.title === "New thread") continue;
    other.set(thread.id, overlay(thread, prior ?? blank, ownThreadFields));
  }
  const screen = overlay(shared, before, ownStateFields);
  const removed = known.flatMap(({ id }) => (other.has(id) ? [] : [id]));
  function update({ threads: current, ...mine }: State): State {
    const threads: Thread[] = [];
    const added = new Map(other);
    for (const thread of current) {
      const prior = old.get(thread.id);
      const latest = other.get(thread.id);
      added.delete(thread.id);
      if (!prior)
        threads.push(thread); // Created locally.
      else if (latest) {
        const next = edited(prior, latest, thread);
        if (
          next !== latest &&
          next.messages === thread.messages &&
          !same(prior.messages, latest.messages)
        )
          next.messages = mergeMessages(prior.messages, latest.messages, thread.messages, same);
        threads.push(next);
      }
      // A stale local edit cannot bring a deleted thread back.
    }
    const next = edited(before, screen, mine);
    const incoming = [...added.values()].filter(({ id }) => !old.has(id));
    const currentId = next.current && removed.includes(next.current) ? null : next.current;
    return { ...next, current: currentId, threads: [...incoming, ...threads] };
  }
  return { state: { ...screen, threads: [...other.values()] }, removed, update };
}
