import { Effect, Layer, Result } from "effect";
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createThread } from "@w-code/web/app/state";
import type { ActiveTurn, Message, State, Thread } from "@w-code/contracts";
import { applyChanges, UnknownPage } from "@w-code/contracts/sync";
import { projectStore, ProjectStore } from "../projects/projects";
import { stateSync, StateSync } from "./sync";

/** A page as the workbench is one: it holds a state, saves all of it and applies what it is told. */
function setup(running: ActiveTurn[] = []) {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "wcb-sync-")));
  const db = new Database(":memory:");
  const store = projectStore(db);
  const project = store.add(folder).id;
  const sync = stateSync(store, () => running);
  function page(id: string) {
    sync.join(id);
    let state: State = structuredClone(store.read());
    return {
      get state() {
        return state;
      },
      thread: (thread: string) => state.threads.find((item) => item.id === thread)!,
      edit(change: (state: State) => State) {
        state = change(state);
      },
      patch(thread: string, change: Partial<Thread>) {
        this.edit((s) => ({
          ...s,
          threads: s.threads.map((item) => (item.id === thread ? { ...item, ...change } : item)),
        }));
      },
      save: () => sync.write(id, JSON.parse(JSON.stringify(state)), [project]),
      pull() {
        const changes = JSON.parse(JSON.stringify(sync.changes(id)));
        state = applyChanges(state, changes);
        return changes as ReturnType<typeof sync.changes>;
      },
    };
  }
  const thread = (title: string, messages: Message[] = []) => ({
    ...createThread("codex", { project }),
    title,
    messages,
  });
  const saved = () => store.read();
  return {
    sync,
    page,
    thread,
    saved,
    store,
    db,
    project,
    folder,
    close: () => (sync.close(), rmSync(folder, { recursive: true })),
  };
}
const turn = (id: string, text: string): Message[] => [
  { role: "user", text: "ask " + id, turnId: id },
  { role: "assistant", text, turnId: id, finishedAt: 1 },
];

test("two pages change different threads and different fields of one thread, and both stay", () => {
  const { page, thread, saved, close } = setup();
  const desk = page("desk");
  const [a, b] = [thread("A", turn("1", "one")), thread("B")];
  desk.edit((s) => ({ ...s, threads: [a, b] }));
  desk.save();
  const phone = page("phone");
  phone.patch(a.id, { title: "Renamed on the phone" });
  phone.save();
  // The desk has not heard of it and saves its own whole state.
  desk.patch(a.id, { pinned: true });
  desk.patch(b.id, { title: "B2" });
  desk.save();
  expect(saved().threads.find((x) => x.id === a.id)).toMatchObject({
    title: "Renamed on the phone",
    pinned: true,
  });
  desk.pull();
  phone.pull();
  expect(desk.thread(a.id)).toMatchObject({ title: "Renamed on the phone", pinned: true });
  expect(phone.thread(a.id)).toMatchObject({ title: "Renamed on the phone", pinned: true });
  expect(phone.thread(b.id).title).toBe("B2");
  // Nothing is left to tell, so the pages do not answer each other for ever.
  desk.save();
  phone.save();
  for (const side of [desk, phone])
    expect(side.pull()).toEqual({ added: [], patches: [], removed: [], activeTurns: [] });
  close();
});

test("new and deleted threads reach the other page, and a stale save does not bring one back", () => {
  const { page, thread, saved, close } = setup();
  const desk = page("desk");
  const old = thread("Old", turn("1", "one"));
  desk.edit((s) => ({ ...s, threads: [old] }));
  desk.save();
  const phone = page("phone");
  const fresh = { ...thread("From the phone", turn("2", "two")), draft: "unsent", tabs: ["a.ts"] };
  phone.edit((s) => ({ ...s, threads: [fresh] }));
  phone.save();
  desk.patch(old.id, { title: "Edited meanwhile" });
  desk.save();
  expect(saved().threads.map((x) => x.id)).toEqual([fresh.id]);
  expect(desk.pull()).toMatchObject({
    added: [{ id: fresh.id, draft: "", tabs: [] }],
    removed: [old.id],
  });
  // The desk got it without the draft. Its next save must not erase the phone's.
  desk.save();
  expect(saved().threads[0]).toMatchObject({ draft: "unsent", tabs: ["a.ts"] });
  // An empty thread is nobody else's business yet.
  phone.edit((s) => ({ ...s, threads: [thread("New thread"), ...s.threads] }));
  phone.save();
  expect(desk.pull().added).toEqual([]);
  desk.save();
  expect(saved().threads).toHaveLength(2);
  close();
});

test("a page that sends only what it changed names the threads that are gone or went elsewhere", () => {
  const { sync, page, thread, saved, store, project, folder, close } = setup();
  mkdirSync(join(folder, "other"));
  const other = store.add(join(folder, "other")).id;
  const desk = page("desk");
  const [moves, stays, goes, last] = ["Moves", "Stays", "Goes", "Last"].map((title) => thread(title));
  desk.edit((s) => ({ ...s, threads: [moves, stays, goes, last] }));
  desk.save();
  const send = (threads: Thread[], to: string, removed?: string[]) =>
    sync.write("desk", { ...desk.state, threads }, [to], true, removed);
  send([{ ...moves, project: other }], other);
  send([{ ...last, pinned: true }], project, [moves.id, goes.id]);
  expect(saved().threads.map((item) => [item.title, item.project, item.pinned])).toEqual([
    ["Stays", project, false],
    ["Last", project, true],
    ["Moves", other, false],
  ]);
  close();
});

test("a save that did not reach the database can be sent again", () => {
  const { sync, page, thread, store, db, close } = setup();
  const desk = page("desk");
  const [a, b] = [thread("A"), thread("B")];
  desk.edit((s) => ({ ...s, threads: [a, b] }));
  desk.save();
  const phone = page("phone");
  phone.patch(b.id, { title: "B2" });
  phone.save();
  desk.edit((s) => ({ ...s, threads: [{ ...a, title: "A2" }] }));
  const fails = db.transaction(() => {
    desk.save();
    throw Error("The disk is full");
  });
  expect(fails).toThrow("The disk is full");
  sync.revert("desk");
  expect(store.read().threads.map(({ title }) => title)).toEqual(["A", "B2"]);
  desk.save();
  expect(store.read().threads.map(({ title }) => title)).toEqual(["A2"]);
  close();
});

test("a thread one page moves to another project arrives there while a second page is open", () => {
  const { sync, page, thread, saved, store, project, folder, close } = setup();
  mkdirSync(join(folder, "other"));
  const other = store.add(join(folder, "other")).id;
  const desk = page("desk");
  const [moves, stays] = [thread("Moves"), thread("Stays")];
  desk.edit((s) => ({ ...s, threads: [moves, stays] }));
  desk.save();
  const phone = page("phone");
  phone.patch(moves.id, { pinned: true });
  phone.save();

  // The workbench saves the project a thread arrives in before the one it left.
  desk.patch(moves.id, { project: other });
  for (const id of [other, project])
    sync.write(
      "desk",
      { ...desk.state, threads: desk.state.threads.filter((item) => item.project === id) },
      [id],
    );
  const where = (state: State) => state.threads.map((item) => [item.title, item.project]).sort();
  const expected = [
    ["Moves", other],
    ["Stays", project],
  ];
  expect(where(saved())).toEqual(expected);
  expect(saved().threads.find((item) => item.id === moves.id)?.pinned).toBeTrue();
  phone.pull();
  expect(where(phone.state)).toEqual(expected);
  close();
});

test("turns from both pages stay, and a rewind on one removes the turn on the other", () => {
  const { page, thread, saved, close } = setup();
  const desk = page("desk");
  const a = thread("A", [...turn("1", "one"), ...turn("2", "two")]);
  desk.edit((s) => ({ ...s, threads: [a] }));
  desk.save();
  const phone = page("phone");
  phone.patch(a.id, { messages: [...a.messages, ...turn("3", "phone")] });
  phone.save();
  desk.patch(a.id, { messages: turn("1", "one") });
  desk.save();
  const ids = (messages: Message[]) => [...new Set(messages.map((message) => message.turnId))];
  expect(ids(saved().threads[0].messages)).toEqual(["1", "3"]);
  // The phone starts a turn before it hears of the rewind.
  phone.patch(a.id, { messages: [...phone.thread(a.id).messages, ...turn("4", "later")] });
  phone.pull();
  desk.pull();
  expect(ids(phone.thread(a.id).messages)).toEqual(["1", "3", "4"]);
  expect(ids(desk.thread(a.id).messages)).toEqual(["1", "3"]);
  phone.save();
  expect(ids(saved().threads[0].messages)).toEqual(["1", "3", "4"]);
  close();
});

test("a running turn is followed once and its saved text is not sent while it streams", () => {
  const running: ActiveTurn[] = [];
  const { sync, page, thread, close } = setup(running);
  const desk = page("desk");
  const a = thread("A", turn("1", "one"));
  desk.edit((s) => ({ ...s, threads: [a] }));
  desk.save();
  const phone = page("phone");
  running.push({
    id: "2",
    thread: a.id,
    workspace: "",
    provider: "codex",
    access: "read-only",
    userText: "hi",
    started: 5,
  });
  sync.follows("phone", "2");
  expect(desk.pull().activeTurns).toEqual([]);
  const live: Message[] = [
    { role: "user", text: "hi", turnId: "2" },
    { role: "assistant", text: "", turnId: "2" },
  ];
  phone.patch(a.id, { messages: [...a.messages, ...live] });
  phone.save();
  expect(phone.pull().activeTurns).toEqual([]);
  expect(desk.pull()).toMatchObject({ activeTurns: [{ id: "2" }], patches: [{ id: a.id }] });
  expect(desk.thread(a.id).messages).toHaveLength(4);
  phone.patch(a.id, { messages: [...a.messages, live[0], { ...live[1], text: "part" }] });
  phone.save();
  expect(desk.pull()).toMatchObject({ activeTurns: [], patches: [] });
  running.pop();
  // One page has the end already. A late save of the other cannot undo it.
  const done = [...a.messages, live[0], { ...live[1], text: "part and end", finishedAt: 9 }];
  desk.patch(a.id, { messages: done });
  desk.save();
  phone.patch(a.id, { messages: [...a.messages, live[0], { ...live[1], text: "part and" }] });
  phone.save();
  phone.pull();
  expect(phone.thread(a.id).messages.at(-1)?.text).toBe("part and end");
  close();
});

test("shared settings merge, and what belongs to a screen is not sent", () => {
  const { page, saved, close, folder } = setup();
  const desk = page("desk");
  desk.save();
  const phone = page("phone");
  const file = (text: string) => ({ "a.ts": { text, saved: "", version: "1" } });
  desk.edit((s) => ({ ...s, fontSize: 15, recovery: { [folder]: file("desk") } }));
  desk.save();
  phone.edit((s) => ({ ...s, wordWrap: true, current: "x", recovery: { other: file("phone") } }));
  phone.save();
  expect(saved()).toMatchObject({ fontSize: 15, wordWrap: true });
  expect(Object.keys(saved().recovery!).sort()).toEqual([folder, "other"].sort());
  expect(desk.pull().shared).toEqual({ wordWrap: true });
  close();
});

test("the only page hears of a thread the host changed itself", async () => {
  const { sync, page, thread, project, store, close } = setup();
  const desk = page("desk");
  const a = thread("A", turn("1", "one"));
  desk.edit((s) => ({ ...s, threads: [a] }));
  desk.save();
  const heard = Promise.withResolvers<void>();
  sync.listen("desk", heard.resolve);
  const movedTo = { label: "studio", project: "orbit" };
  const state = store.read();
  store.write({ ...state, threads: [{ ...state.threads[0], movedTo }] }, [project]);
  sync.changed();
  await heard.promise;
  // A save that was on its way does not undo it.
  desk.patch(a.id, { title: "B" });
  desk.save();
  desk.pull();
  expect(desk.thread(a.id)).toMatchObject({ title: "B", movedTo });
  desk.patch(a.id, { movedTo: undefined });
  desk.save();
  expect(store.read().threads[0].movedTo).toBeUndefined();
  close();
});

test("rejoining the same page keeps its live listener and its original unsubscribe", async () => {
  const { sync, close } = setup();
  try {
    sync.join("desk");
    const heard = Promise.withResolvers<void>();
    let calls = 0;
    const stop = sync.listen("desk", () => {
      calls++;
      heard.resolve();
    });
    sync.join("desk");
    sync.changed();
    await heard.promise;
    stop();
    const drained = Promise.withResolvers<void>();
    sync.join("other");
    sync.listen("other", drained.resolve);
    sync.changed();
    await drained.promise;
    expect(calls).toBe(1);
  } finally {
    close();
  }
});

test("a page the host does not know has to load again", () => {
  const { sync, page, close } = setup();
  const desk = page("desk");
  expect(() => sync.changes("gone")).toThrow(UnknownPage);
  for (let i = 0; i < 12; i++) page("p" + i);
  expect(() => desk.save()).toThrow(UnknownPage);
  close();
});

test("a page that sends only what it changed leaves every other thread alone", () => {
  const { sync, page, thread, saved, project, close } = setup();
  const desk = page("desk");
  const [a, b, c] = [thread("A", turn("1", "one")), thread("B", turn("2", "two")), thread("C")];
  desk.edit((s) => ({ ...s, threads: [a, b, c] }));
  desk.save();
  const phone = page("phone");
  // Meanwhile the desk renames the thread the phone writes in, and deletes another.
  desk.edit((s) => ({ ...s, threads: [{ ...a, title: "A2" }, b] }));
  desk.save();
  const added = thread("D", turn("4", "four"));
  const mine = { ...phone.thread(a.id), messages: [...a.messages, ...turn("3", "three")] };
  sync.write("phone", { ...phone.state, threads: [added, mine] }, [project], true);
  const threads = new Map(saved().threads.map((item) => [item.id, item]));
  expect([...threads.keys()].sort()).toEqual([a.id, b.id, added.id].sort());
  expect(threads.get(a.id)).toMatchObject({ title: "A2" });
  expect(threads.get(a.id)!.messages).toHaveLength(4);
  expect(threads.get(b.id)).toEqual(b);
  desk.pull();
  expect(desk.thread(a.id).messages).toHaveLength(4);
  expect(desk.thread(added.id).title).toBe("D");
  // Without a page the host cannot tell what was left out from what was deleted.
  expect(() => sync.write(undefined, { ...phone.state, threads: [] }, [project], true)).toThrow(
    UnknownPage,
  );
  close();
});

test("closing the state sync layer clears pages and cancels pending wakeups", async () => {
  const db = new Database(":memory:");
  let calls = 0;
  try {
    const layer = StateSync.layer(() => []).pipe(Layer.provide(ProjectStore.layer(db)));
    const sync = await Effect.runPromise(
      Effect.gen(function* () {
        const sync = yield* StateSync;
        yield* sync.join("desk");
        yield* sync.listen("desk", () => {
          calls++;
        });
        yield* sync.changed();
        return sync;
      }).pipe(Effect.provide(layer)),
    );
    const result = Effect.runSync(Effect.result(sync.changes("desk")));
    expect(Result.isFailure(result) && result.failure.cause instanceof UnknownPage).toBeTrue();
    await Bun.sleep(200);
    expect(calls).toBe(0);
  } finally {
    db.close();
  }
});
