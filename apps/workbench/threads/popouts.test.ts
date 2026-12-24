import { expect, test } from "bun:test";
import { defaults } from "../../../packages/preferences";
import { resolveLook } from "../../../packages/themes";
import { createThread } from "../app/state";
import { applyChange, changesOf, type PopoutView } from "./popouts";

const project = { id: "orbit", root: "orbit", name: "orbit" };
const user = { role: "user" as const, text: "Hi" };
const view: PopoutView = {
  thread: { ...createThread("codex", { project: "orbit" }), messages: [user] },
  project,
  titling: false,
  branch: "main",
  unsaved: [],
  info: { providers: { codex: true, claude: true }, desktop: true },
  accounts: [],
  commands: [],
  stash: [],
  preferences: defaults,
  look: resolveLook("midnight", "dark", {}),
};
const over = (change: unknown) => structuredClone(change) as never;

test("a window shows what the main window has, and streamed text sends only the last message", () => {
  let shown = applyChange(undefined, over(changesOf(undefined, view)));
  expect(shown).toEqual(view);
  expect(changesOf(view, { ...view, project: { ...project }, unsaved: [] })).toBeUndefined();

  const reply = { role: "assistant" as const, text: "Hel" };
  const started = {
    ...view,
    status: "Streaming…",
    thread: { ...view.thread, draft: "", messages: [user, reply] },
  };
  shown = applyChange(shown, over(changesOf(view, started)));
  const later = {
    ...started,
    status: undefined,
    thread: { ...started.thread, messages: [user, { ...reply, text: "Hello" }] },
  };
  const change = changesOf(started, later)!;
  expect(change).toEqual({
    view: { status: undefined },
    thread: {},
    messages: { from: 1, items: [{ role: "assistant", text: "Hello" }] },
  });
  expect(applyChange(shown, over(change))).toEqual(later);
});

test("removed messages and cleared fields reach the window", () => {
  const long = { ...view, thread: { ...view.thread, snoozedUntil: 5, messages: [user, user, user] } };
  const short = { ...long, thread: { ...long.thread, snoozedUntil: undefined, messages: [user] } };
  const change = changesOf(long, short)!;
  expect(change.messages).toEqual({ from: 1, items: [] });
  const shown = applyChange(applyChange(undefined, over(changesOf(undefined, long))), over(change));
  expect(shown.thread.messages).toEqual([user]);
  expect(shown.thread.snoozedUntil).toBeUndefined();
});
