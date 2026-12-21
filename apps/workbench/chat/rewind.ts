import type { Message, Thread, TurnChange, TurnSummary } from "../../../packages/protocol";

export type RewindTarget = {
  index: number;
  turn: string;
  /** The selected turn and every later turn, oldest first. */
  turns: string[];
  message: Message;
};

// A fork copies its parent's messages with their turn ids, and only the journal of
// the thread that sent a message can rewind it. Copied messages predate the fork.
export function sentHere(thread: Thread, message: Message) {
  return !!message.turnId && (!thread.parent || (message.createdAt ?? 0) >= (thread.createdAt ?? 0));
}

// Only a message sent from this thread has a turn in its journal.
export function rewindTarget(
  thread: Thread,
  index: number,
  turns: TurnSummary[],
): RewindTarget | undefined {
  const message = thread.messages[index];
  if (message?.role !== "user" || !message.turnId) return;
  // The host lists the newest turn first.
  const live = turns
    .filter((turn) => turn.status !== "rolled_back")
    .map((turn) => turn.id)
    .reverse();
  const at = live.indexOf(message.turnId);
  if (at < 0) return;
  return { index, turn: message.turnId, turns: live.slice(at), message };
}

export function restorablePaths(changes: TurnChange[]) {
  return [...new Set(changes.filter((file) => !file.restored).map((file) => file.path))];
}

// The provider session the host should find the last kept message in.
export function keptSession(thread: Thread) {
  return thread.provider === "claude" ? thread.sessionId : undefined;
}

// wc-threads forks.ts preview
function preview(text: string) {
  const line = text.trim().replace(/\s+/g, " ");
  return line.length > 150 ? line.slice(0, 149) + "…" : line;
}

// Title, first three paragraphs and both actions follow wc-threads forks.ts. W Code
// restores a whole isolated worktree. Here each recorded file is checked instead.
export function rewindCopy(
  thread: Thread,
  target: RewindTarget,
  edit: boolean,
  files: number,
  project: string,
) {
  const turns = target.turns.length;
  return {
    title:
      turns === 1
        ? `Rewind “${thread.title}” by one turn?`
        : `Rewind “${thread.title}” by ${turns} turns?`,
    description: [
      preview(target.message.text),
      "This removes the selected turn and all later turns from the conversation and provider history. External actions and separate provider memory remain.",
      edit &&
        (target.message.files?.length
          ? "Only the message text returns to the draft. Reattach any files or context manually."
          : "The message returns to your draft without sending it."),
      files
        ? `Restoring files returns ${files === 1 ? "one recorded file" : files + " recorded files"} in ${project} to the contents from before ${turns === 1 ? "this turn" : "these turns"}. If one was edited since, nothing is restored or rewound.`
        : `Files will stay as they are. The selected ${turns === 1 ? "turn" : "turns"} recorded no file changes to restore.`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    keep: "Rewind and Keep Files",
    restore: "Rewind and Restore Files",
  };
}

export function rewound(
  thread: Thread,
  target: RewindTarget,
  result: { resumeSessionAt?: string },
  edit: boolean,
): Partial<Thread> {
  // Without a message to resume at, the session still remembers the removed turns.
  // The next request then starts a new one from the kept transcript.
  const resumeSessionAt = keptSession(thread) ? result.resumeSessionAt : undefined;
  return {
    messages: thread.messages.slice(0, target.index),
    sessionId: resumeSessionAt ? thread.sessionId : undefined,
    resumeSessionAt,
    ...(edit ? { draft: [thread.draft, target.message.text].filter(Boolean).join("\n\n") } : {}),
  };
}
