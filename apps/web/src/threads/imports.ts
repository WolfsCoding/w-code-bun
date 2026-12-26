import type { SavedConversation, SavedSession, Thread } from "@w-code/contracts";
import { createThread } from "../app/state";
import { lower } from "../palette/match";

export type FolderGroup = { folder: string; sessions: SavedSession[] };

/** The conversations that match every typed word, by folder. The folder used last comes first. */
export function byFolder(sessions: SavedSession[], query: string): FolderGroup[] {
  const words = lower(query).split(/\s+/).filter(Boolean);
  const groups = new Map<string, SavedSession[]>();
  for (const session of sessions) {
    const text = lower([session.title, session.folder, session.provider].join("\n"));
    if (!words.every((word) => text.includes(word))) continue;
    const group = groups.get(session.folder);
    if (group) group.push(session);
    else groups.set(session.folder, [session]);
  }
  return [...groups].map(([folder, items]) => ({ folder, sessions: items }));
}

/** The saved sessions that a thread was already imported from. */
export const importedSessions = (threads: Thread[]) => new Set(threads.flatMap((t) => t.imported ?? []));

export function importedThread(
  session: SavedSession,
  conversation: SavedConversation,
  home: Pick<Thread, "project" | "worktree">,
  settings: Pick<Thread, "model" | "access" | "effort">,
): Thread {
  const thread = createThread(session.provider, home);
  return {
    ...thread,
    ...settings,
    title: session.title,
    messages: conversation.messages,
    createdAt: conversation.messages[0]?.createdAt ?? session.updated,
    imported: session.id,
    // The saved conversation belongs to its CLI, so the first message copies it.
    sessionId: session.id,
    forkSession: true,
  };
}
