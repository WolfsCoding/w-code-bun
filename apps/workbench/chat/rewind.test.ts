import { expect, test } from "bun:test";
import { buildArgs } from "../../../packages/agents";
import type { Thread, TurnChange, TurnSummary } from "../../../packages/protocol";
import { createThread, promptFor } from "../state";
import { restorablePaths, rewindCopy, rewindTarget, rewound, sentHere } from "./rewind";

const turn = (id: string, status: TurnSummary["status"] = "completed") =>
  ({ id, status }) as TurnSummary;
function conversation(provider: Thread["provider"] = "claude"): Thread {
  return {
    ...createThread(provider),
    title: "Search",
    sessionId: "session",
    draft: "Unsent",
    messages: [
      { role: "user", text: "Inherited" },
      { role: "user", turnId: "turn-1", text: "First" },
      { role: "assistant", turnId: "turn-1", text: "Reply 1" },
      { role: "user", turnId: "turn-2", text: "Second", files: ["src/search.ts"] },
      { role: "assistant", turnId: "turn-2", text: "Reply 2" },
      { role: "user", turnId: "turn-3", text: "Third" },
      { role: "assistant", turnId: "turn-3", text: "Reply 3" },
    ],
  };
}
// The host lists the newest turn first.
const turns = [turn("turn-3"), turn("gone", "rolled_back"), turn("turn-2"), turn("turn-1")];
const args = (thread: Thread, text: string) =>
  buildArgs({
    provider: "claude",
    access: "read-only",
    cwd: ".",
    signal: new AbortController().signal,
    sessionId: thread.sessionId,
    resumeSessionAt: thread.sessionId ? thread.resumeSessionAt : undefined,
    prompt: promptFor(thread, text),
  });

test("a rewind target covers the selected turn and every later live turn", () => {
  const thread = conversation();
  expect(rewindTarget(thread, 3, turns)).toMatchObject({
    turn: "turn-2",
    turns: ["turn-2", "turn-3"],
  });
  expect(rewindTarget(thread, 5, turns)?.turns).toEqual(["turn-3"]);
  // A reply, a message copied from a fork parent and a turn the journal no longer lists.
  expect(rewindTarget(thread, 4, turns)).toBeUndefined();
  expect(rewindTarget(thread, 0, turns)).toBeUndefined();
  expect(rewindTarget(thread, 3, [turn("turn-3"), turn("turn-2", "rolled_back")])).toBeUndefined();
});

test("a fork offers rewind only on the messages it sent itself", () => {
  const sent = (createdAt?: number) =>
    ({ role: "user", turnId: "turn", text: "Hi", createdAt }) as const;
  const thread = { ...conversation(), createdAt: 200 };
  expect(sentHere(thread, sent(100))).toBeTrue();
  expect(sentHere(thread, { role: "user", text: "No turn" })).toBeFalse();
  const fork = { ...thread, parent: "parent" };
  expect(sentHere(fork, sent(100))).toBeFalse();
  expect(sentHere(fork, sent(200))).toBeTrue();
  // Journal recovery restores a sent message without its time. Rewinding it would work,
  // but it cannot be told apart from a copied one.
  expect(sentHere(fork, sent())).toBeFalse();
});

test("a Claude rewind resumes once at the kept message and keeps the draft", () => {
  const thread = conversation();
  const target = rewindTarget(thread, 3, turns)!;
  const kept = { ...thread, ...rewound(thread, target, { resumeSessionAt: "head-1" }, false) };
  expect(kept.messages).toEqual(thread.messages.slice(0, 3));
  expect(kept.draft).toBe("Unsent");
  expect(args(kept, "Next").slice(-4)).toEqual(["--resume", "session", "--resume-session-at", "head-1"]);
  const edited = rewound(thread, target, { resumeSessionAt: "head-1" }, true);
  expect(edited.draft).toBe("Unsent\n\nSecond");
  expect(rewound({ ...thread, draft: "" }, target, {}, true).draft).toBe("Second");
});

test("a rewind without a kept message starts a new session from the kept transcript", () => {
  const thread = conversation();
  // A session from before cursors were recorded, and a rewind to the first sent message.
  for (const index of [3, 1]) {
    const kept = { ...thread, ...rewound(thread, rewindTarget(thread, index, turns)!, {}, false) };
    expect(kept.sessionId).toBeUndefined();
    expect(kept.resumeSessionAt).toBeUndefined();
    expect(args(kept, "Next").join(" ")).not.toContain("--resume");
    const prompt = promptFor(kept, "Next");
    expect(prompt).toStartWith("Earlier conversation for context:\nuser: Inherited");
    expect(prompt).not.toContain("Reply " + index);
  }
  // Codex has no native rewind, even when the host knows a cursor.
  const codex = conversation("codex");
  const kept = rewound(codex, rewindTarget(codex, 3, turns)!, { resumeSessionAt: "head-1" }, false);
  expect(kept).toMatchObject({ sessionId: undefined, resumeSessionAt: undefined });
});

test("the confirmation names the turns, the draft and the files it would restore", () => {
  const thread = conversation();
  const target = rewindTarget(thread, 3, turns)!;
  const copy = rewindCopy(thread, target, true, 2, "orbit");
  expect(copy.title).toBe("Rewind “Search” by 2 turns?");
  expect(copy.description.split("\n\n")).toEqual([
    "Second",
    "This removes the selected turn and all later turns from the conversation and provider history. External actions and separate provider memory remain.",
    "Only the message text returns to the draft. Reattach any files or context manually.",
    "Restoring files returns 2 recorded files in orbit to the contents from before these turns. If one was edited since, nothing is restored or rewound.",
  ]);
  const last = rewindCopy(thread, rewindTarget(thread, 5, turns)!, true, 0, "orbit");
  expect(last.title).toBe("Rewind “Search” by one turn?");
  expect(last.description.split("\n\n").slice(2)).toEqual([
    "The message returns to your draft without sending it.",
    "Files will stay as they are. The selected turn recorded no file changes to restore.",
  ]);
  expect(rewindCopy(thread, target, false, 0, "orbit").description).toEndWith(
    "The selected turns recorded no file changes to restore.",
  );
  expect(rewindCopy(thread, target, false, 1, "orbit").description).toContain(
    "returns one recorded file in orbit to the contents from before these turns",
  );
  const change = (path: string, restored?: boolean) => ({ path, restored }) as TurnChange;
  expect(restorablePaths([change("a.ts"), change("b.ts", true), change("a.ts")])).toEqual(["a.ts"]);
});
