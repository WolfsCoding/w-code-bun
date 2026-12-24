import type { Thread } from "../../../packages/protocol";

/** The provider's session belongs to a folder. Without it the next request gets the conversation as text. */
export const noSession: Partial<Thread> = {
  sessionId: undefined,
  forkSession: undefined,
  resumeSessionAt: undefined,
  watching: undefined,
};

/**
 * What changes when a thread goes on in another project. `from` is the folder it leaves. The
 * provider session, the open files and the recorded file changes belong to that folder. Without
 * a session the next request gets the conversation as text.
 */
export function movedTo(thread: Thread, project: string, from: string): Partial<Thread> {
  return {
    project,
    worktree: undefined,
    ...noSession,
    tabs: [],
    active: "",
    preview: undefined,
    editorGroups: undefined,
    activeGroup: undefined,
    moved: { at: Date.now(), from: [...new Set([...(thread.moved?.from ?? []), from])] },
  };
}

/** The thread and its side chats, which work in the same folder. */
export const withSideChats = (threads: Thread[], id: string) =>
  threads.filter((thread) => thread.id === id || (thread.side && thread.parent === id));
