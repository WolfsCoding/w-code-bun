import type { Attachment } from "../../../../packages/protocol";
import { attachFiles, type Picked } from "./files";
import type { Session } from "./session";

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
const watchers = new Set<() => void>();

export const draftOf = (key: string) => drafts.get(key) ?? empty;
export function changeDraft(key: string, change: Partial<Unsent>) {
  drafts.set(key, { ...draftOf(key), ...change });
  for (const watcher of [...watchers]) watcher();
}
export function dropDraft(key: string) {
  drafts.delete(key);
  for (const watcher of [...watchers]) watcher();
}
export function watchDrafts(watcher: () => void) {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}
/** Adds files to a draft. It goes on while another screen is open. */
export async function attachTo(key: string, session: Session, pick: () => Promise<Picked[]>) {
  if (draftOf(key).copying !== undefined) return;
  changeDraft(key, { problem: "" });
  try {
    const picked = await pick();
    if (!picked.length) return;
    changeDraft(key, { copying: 0 });
    const { added, failed } = await attachFiles(session, picked, draftOf(key).files, (copying) =>
      changeDraft(key, { copying }),
    );
    changeDraft(key, { files: [...draftOf(key).files, ...added], problem: failed.join("\n") });
  } catch (error) {
    changeDraft(key, { problem: error instanceof Error ? error.message : String(error) });
  } finally {
    changeDraft(key, { copying: undefined });
  }
}
