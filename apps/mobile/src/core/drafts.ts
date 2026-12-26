import * as Effect from "effect/Effect";
import type { Attachment } from "@w-code/contracts";
import {
  attachmentError,
  attachFilesEffect,
  runFiles,
  type AttachmentTarget,
  type Picked,
} from "./files";

/** What was typed and picked and not sent, for as long as the app runs. */
export type Unsent = {
  text: string;
  files: Attachment[];
  /** How much of the files being copied is on the computer, up to 1. */
  copying?: number;
  problem: string;
};
const empty: Unsent = { text: "", files: [], problem: "" };
const drafts = new Map<string, Unsent>();
const active = new Map<string, AbortController>();
const watchers = new Set<() => void>();

export const draftOf = (key: string) => drafts.get(key) ?? empty;
export function changeDraft(key: string, change: Partial<Unsent>) {
  drafts.set(key, { ...draftOf(key), ...change });
  for (const watcher of [...watchers]) watcher();
}
export function dropDraft(key: string) {
  const pending = active.get(key);
  active.delete(key);
  pending?.abort();
  drafts.delete(key);
  for (const watcher of [...watchers]) watcher();
}
export function watchDrafts(watcher: () => void) {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}
/** The draft owns the picker and its batch, even when another screen is open. */
export function attachTo(key: string, session: AttachmentTarget, pick: () => Promise<Picked[]>) {
  if (active.has(key) || draftOf(key).copying !== undefined) return Promise.resolve();
  const stop = new AbortController();
  active.set(key, stop);
  const update = (change: Partial<Unsent>) => {
    if (active.get(key) === stop) changeDraft(key, change);
  };
  const clear = () => {
    if (active.get(key) !== stop) return;
    active.delete(key);
    changeDraft(key, { copying: undefined });
  };
  const work = Effect.gen(function* () {
    update({ problem: "" });
    const picked = yield* Effect.tryPromise({ try: pick, catch: attachmentError });
    if (!picked.length) return;
    update({ copying: 0 });
    const { added, failed } = yield* attachFilesEffect(picked, draftOf(key).files, (copying) =>
      update({ copying }),
    );
    update({ files: [...draftOf(key).files, ...added], problem: failed.join("\n") });
  }).pipe(
    Effect.catch((error) => Effect.sync(() => update({ problem: error.message }))),
    Effect.ensuring(Effect.sync(clear)),
  );
  return runFiles(session, work, stop.signal).catch((error: unknown) => {
    // The session may have closed before it could start the picker.
    update({ problem: attachmentError(error).message });
    clear();
  });
}
