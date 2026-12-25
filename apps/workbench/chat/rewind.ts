import { canResumeAt, providerInfo } from "../../../packages/agents/providers";
import type { Message, Thread, TurnChange, TurnSummary, WireEvent } from "../../../packages/protocol";
import { attachedNames } from "../../../packages/protocol/transcript";
import { addAttachments } from "./attachments";

export type RewindTarget = {
  index: number;
  turn: string;
  /** The selected turn and every later turn, oldest first. */
  turns: string[];
  /** The newest turn that stays. */
  kept?: TurnSummary;
  message: Message;
};

// A fork copies its parent's messages with their turn ids, and only the journal of
// the thread that sent a message can rewind it. Copied messages predate the fork. The file
// changes of messages sent before a move belong to the folder the thread left.
export function sentHere(thread: Thread, message: Message) {
  const since = Math.max(thread.parent ? (thread.createdAt ?? 0) : 0, thread.moved?.at ?? 0);
  return !!message.turnId && (message.createdAt ?? 0) >= since;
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
  const live = turns.filter((turn) => turn.status !== "rolled_back").reverse();
  const at = live.findIndex((turn) => turn.id === message.turnId);
  if (at < 0) return;
  return {
    index,
    turn: message.turnId,
    turns: live.slice(at).map((turn) => turn.id),
    kept: live[at - 1],
    message,
  };
}

export function restorablePaths(changes: TurnChange[]) {
  return [...new Set(changes.filter((file) => !file.restored).map((file) => file.path))];
}

// The provider session the host should find the last kept message in.
export function keptSession(thread: Thread) {
  return providerInfo[thread.provider].rewinds && thread.sessionId;
}

// Whether the provider can resume its own session at the kept turn. The host decides
// the same from its journal: that turn ran in the session the thread still uses, and the
// provider recorded a point in it to resume at.
export function resumable(thread: Thread, kept: TurnSummary | undefined, events: WireEvent[]) {
  const session = keptSession(thread);
  return (
    !!session &&
    !!kept &&
    canResumeAt(thread.provider, kept.status) &&
    events.findLast((event) => event.type === "session")?.value === session &&
    events.some((event) => (event.type === "end" || event.type === "error") && event.messageRecorded)
  );
}

// wc-threads forks.ts preview
function preview(text: string) {
  const line = text.trim().replace(/\s+/g, " ");
  return line.length > 150 ? line.slice(0, 149) + "…" : line;
}

// Rows of the message pickers in wc-threads forks.ts, newest first: sent messages that
// can be rewound, or replies to fork after. A turn keeps its number after a rewind.
export function pickerRows(
  thread: Thread,
  turns: TurnSummary[],
  action: "edit" | "rewind" | "fork",
  busy: boolean,
) {
  const ordinal = new Map(turns.toReversed().map((turn, at) => [turn.id, at + 1]));
  const listed = (message: Message, index: number) =>
    action === "fork"
      ? message.role === "assistant" &&
        !!message.text.trim() &&
        !(busy && index === thread.messages.length - 1)
      : sentHere(thread, message) &&
        !!rewindTarget(thread, index, turns) &&
        (action === "rewind" || !!message.text.trim() || !!message.attachments?.length);
  return thread.messages
    .flatMap((message, index): [label: string, index: number, hint: string][] => {
      if (!listed(message, index)) return [];
      const turn = sentHere(thread, message) && ordinal.get(message.turnId!);
      return [
        [
          preview(message.text || attachedNames(message.attachments)) || "Attachment",
          index,
          turn ? "Turn " + turn : "Inherited response",
        ],
      ];
    })
    .reverse();
}

// Title, first three paragraphs and both actions follow wc-threads forks.ts. W Code
// restores a whole isolated worktree. Here each recorded file is checked instead.
// W Code refuses a provider that cannot rewind. Here its session starts over, and the
// second paragraph says so.
export function rewindCopy(
  thread: Thread,
  target: RewindTarget,
  edit: boolean,
  files: number,
  project: string,
  resumes: boolean,
) {
  const turns = target.turns.length;
  return {
    title:
      turns === 1
        ? `Rewind “${thread.title}” by one turn?`
        : `Rewind “${thread.title}” by ${turns} turns?`,
    description: [
      preview(target.message.text || attachedNames(target.message.attachments)),
      resumes
        ? "This removes the selected turn and all later turns from the conversation and provider history. External actions and separate provider memory remain."
        : `This removes the selected turn and all later turns from the conversation. ${
            target.index
              ? "The next request starts a new provider session with the kept conversation as text, shortened when it is long."
              : "The next request starts a new provider session."
          } External actions and separate provider memory remain.`,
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
  /** What the confirmation announced. */
  resumes: boolean,
): Partial<Thread> {
  // Without a message to resume at, the session still remembers the removed turns.
  // The next request then starts a new one from the kept transcript.
  const resumeSessionAt = resumes && keptSession(thread) ? result.resumeSessionAt : undefined;
  return {
    messages: thread.messages.slice(0, target.index),
    // Rewound to its first message, the thread still works where it did.
    ...(target.index === 0 && { start: { kind: "checkout" } }),
    sessionId: resumeSessionAt ? thread.sessionId : undefined,
    resumeSessionAt,
    ...(edit
      ? {
          draft: [thread.draft, target.message.text].filter(Boolean).join("\n\n"),
          attachments: addAttachments(thread.attachments ?? [], target.message.attachments ?? []),
        }
      : {}),
  };
}
