import { expect, test } from "bun:test";
import { buildArgs } from "../../../packages/agents/fixtures/args";
import type { Thread, TurnChange, TurnSummary, WireEvent } from "../../../packages/protocol";
import { createThread, promptFor } from "../app/state";
import {
  pickerRows,
  restorablePaths,
  resumable,
  rewindCopy,
  rewindTarget,
  rewound,
  sentHere,
} from "./rewind";

const turn = (id: string, status: TurnSummary["status"] = "completed") =>
  ({ id, status }) as TurnSummary;
function conversation(provider: Thread["provider"] = "claude"): Thread {
  return {
    ...createThread(provider, { project: "/project" }),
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

test("the pickers list rewindable messages and replies newest first with their turn", () => {
  const thread = conversation();
  expect(pickerRows(thread, turns, "rewind", false)).toEqual([
    ["Third", 5, "Turn 4"],
    ["Second", 3, "Turn 2"],
    ["First", 1, "Turn 1"],
  ]);
  // Edit from Here needs text or a file to return to the draft.
  const blank = { ...thread, messages: thread.messages.with(3, { ...thread.messages[3], text: " " }) };
  expect(pickerRows(blank, turns, "rewind", false)[1]).toEqual(["Attachment", 3, "Turn 2"]);
  expect(pickerRows(blank, turns, "edit", false).map((row) => row[1])).toEqual([5, 1]);
  blank.messages[3].attachments = [{ name: "a.png" }];
  expect(pickerRows(blank, turns, "edit", false).map((row) => row[1])).toEqual([5, 3, 1]);
  expect(pickerRows(thread, turns, "fork", false)).toEqual([
    ["Reply 3", 6, "Turn 4"],
    ["Reply 2", 4, "Turn 2"],
    ["Reply 1", 2, "Turn 1"],
  ]);
  // The reply of a running turn is not complete.
  expect(pickerRows(thread, turns, "fork", true).map((row) => row[1])).toEqual([4, 2]);
  // A fork lists what it inherited for forking only.
  const sent = (message: Thread["messages"][number], createdAt: number) => ({ ...message, createdAt });
  const fork = {
    ...thread,
    parent: "parent",
    createdAt: 200,
    messages: thread.messages.map((message, index) => sent(message, index < 5 ? 100 : 300)),
  };
  expect(pickerRows(fork, turns, "rewind", false)).toEqual([["Third", 5, "Turn 4"]]);
  expect(pickerRows(fork, turns, "fork", false).map((row) => row[2])).toEqual([
    "Turn 4",
    "Inherited response",
    "Inherited response",
  ]);
});

test("a Claude rewind resumes once at the kept message and keeps the draft", () => {
  const thread = conversation();
  const target = rewindTarget(thread, 3, turns)!;
  const kept = { ...thread, ...rewound(thread, target, { resumeSessionAt: "head-1" }, false, true) };
  expect(kept.messages).toEqual(thread.messages.slice(0, 3));
  expect(kept.draft).toBe("Unsent");
  expect(args(kept, "Next").slice(-4)).toEqual(["--resume", "session", "--resume-session-at", "head-1"]);
  const edited = rewound(thread, target, { resumeSessionAt: "head-1" }, true, true);
  expect(edited.draft).toBe("Unsent\n\nSecond");
  expect(rewound({ ...thread, draft: "" }, target, {}, true, true).draft).toBe("Second");
  const attachments = [{ name: "a.png" }];
  const sent = { ...target, message: { ...target.message, attachments } };
  const own = { ...thread, attachments: [{ name: "b.png" }] };
  expect(rewound(own, sent, {}, true, true).attachments).toEqual([{ name: "b.png" }, { name: "a.png" }]);
  expect(rewound(own, sent, {}, false, true).attachments).toBeUndefined();
});

test("a rewind without a kept message starts a new session from the kept transcript", () => {
  const thread = conversation();
  // A session from before cursors were recorded, and a rewind to the first sent message.
  for (const index of [3, 1]) {
    const kept = { ...thread, ...rewound(thread, rewindTarget(thread, index, turns)!, {}, false, true) };
    expect(kept.sessionId).toBeUndefined();
    expect(kept.resumeSessionAt).toBeUndefined();
    expect(args(kept, "Next").join(" ")).not.toContain("--resume");
    const prompt = promptFor(kept, "Next");
    expect(prompt).toStartWith("Earlier conversation for context:\n");
    expect(prompt).toContain("\n\nuser: Inherited");
    expect(prompt).not.toContain("Reply " + index);
  }
  // An ACP agent cannot rewind, even when the host knows a point.
  const other = conversation("kiro");
  const at = { resumeSessionAt: "head-1" };
  const kept = rewound(other, rewindTarget(other, 3, turns)!, at, false, true);
  expect(kept).toMatchObject({ sessionId: undefined, resumeSessionAt: undefined });
  // The confirmation announced a new session. A cursor from the host does not change that.
  const announced = rewound(
    thread,
    rewindTarget(thread, 3, turns)!,
    { resumeSessionAt: "head-1" },
    false,
    false,
  );
  expect(announced).toMatchObject({ sessionId: undefined, resumeSessionAt: undefined });
});

test("only a turn that recorded a point in the kept session can be resumed at", () => {
  const thread = conversation();
  const events: WireEvent[] = [
    { type: "session", value: "session" },
    { type: "end", value: "", messageRecorded: true },
  ];
  expect(rewindTarget(thread, 3, turns)?.kept?.id).toBe("turn-1");
  expect(rewindTarget(thread, 1, turns)?.kept).toBeUndefined();
  expect(resumable(thread, turn("turn-1"), events)).toBeTrue();
  expect(resumable(thread, undefined, events)).toBeFalse();
  expect(resumable(thread, turn("turn-1", "interrupted"), events)).toBeFalse();
  expect(resumable(thread, turn("turn-1", "failed"), events)).toBeFalse();
  // A turn from before message ids were recorded, and one from an earlier session.
  expect(resumable(thread, turn("turn-1"), [events[0], { type: "end", value: "" }])).toBeFalse();
  expect(resumable(thread, turn("turn-1"), [{ type: "session", value: "old" }, events[1]])).toBeFalse();
  expect(resumable({ ...thread, sessionId: undefined }, turn("turn-1"), events)).toBeFalse();
  expect(resumable(conversation("kiro"), turn("turn-1"), events)).toBeFalse();
  // Codex keeps a stopped turn whole.
  const stopped: WireEvent[] = [events[0], { type: "error", value: "Stopped", messageRecorded: true }];
  const codex = conversation("codex");
  expect(resumable(codex, turn("turn-1"), events)).toBeTrue();
  expect(resumable(codex, turn("turn-1", "interrupted"), stopped)).toBeTrue();
  expect(resumable(thread, turn("turn-1", "interrupted"), stopped)).toBeFalse();
});

test("the confirmation names the turns, the draft and the files it would restore", () => {
  const thread = conversation();
  const target = rewindTarget(thread, 3, turns)!;
  const copy = rewindCopy(thread, target, true, 2, "orbit", true);
  expect(copy.title).toBe("Rewind “Search” by 2 turns?");
  expect(copy.description.split("\n\n")).toEqual([
    "Second",
    "This removes the selected turn and all later turns from the conversation and provider history. External actions and separate provider memory remain.",
    "Only the message text returns to the draft. Reattach any files or context manually.",
    "Restoring files returns 2 recorded files in orbit to the contents from before these turns. If one was edited since, nothing is restored or rewound.",
  ]);
  const last = rewindCopy(thread, rewindTarget(thread, 5, turns)!, true, 0, "orbit", true);
  expect(last.title).toBe("Rewind “Search” by one turn?");
  expect(last.description.split("\n\n").slice(2)).toEqual([
    "The message returns to your draft without sending it.",
    "Files will stay as they are. The selected turn recorded no file changes to restore.",
  ]);
  expect(rewindCopy(thread, target, false, 0, "orbit", true).description).toEndWith(
    "The selected turns recorded no file changes to restore.",
  );
  expect(rewindCopy(thread, target, false, 1, "orbit", true).description).toContain(
    "returns one recorded file in orbit to the contents from before these turns",
  );
  // Without a point to resume at, the second paragraph says what the provider gets instead.
  expect(rewindCopy(thread, target, false, 0, "orbit", false).description.split("\n\n")[1]).toBe(
    "This removes the selected turn and all later turns from the conversation. The next request starts a new provider session with the kept conversation as text, shortened when it is long. External actions and separate provider memory remain.",
  );
  const first = { ...thread, messages: thread.messages.slice(1) };
  expect(
    rewindCopy(first, rewindTarget(first, 0, turns)!, false, 0, "orbit", false).description.split(
      "\n\n",
    )[1],
  ).toBe(
    "This removes the selected turn and all later turns from the conversation. The next request starts a new provider session. External actions and separate provider memory remain.",
  );
  const change = (path: string, restored?: boolean) => ({ path, restored }) as TurnChange;
  expect(restorablePaths([change("a.ts"), change("b.ts", true), change("a.ts")])).toEqual(["a.ts"]);
});
