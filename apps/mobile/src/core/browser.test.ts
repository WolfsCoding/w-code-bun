import { expect, test } from "bun:test";
import type {
  BrowserEvent,
  BrowserRequest,
  BrowserTab,
  ThreadBrowser,
} from "../../../../packages/browser/types";
import { browserOf } from "./browser";
import type { Events } from "./net";

/* The rules of the pictures. scripts/checks/devices/mobile-browser.ts uses real pages. */
const tab = (id: string): BrowserTab => ({
  ...{ id, url: "http://localhost:3000/", title: id, scheme: "system", errors: 0 },
  ...{ loading: false, back: false, forward: false, picking: false },
});
const state = (active: string | null, ...tabs: string[]): ThreadBrowser => ({
  ...{ tabs: tabs.map(tab), active, stopped: false },
});
function open(first: ThreadBrowser) {
  const sent: BrowserRequest[] = [];
  let events!: Events;
  const browser = browserOf(
    {
      socket(path, given) {
        expect(path).toBe("/api/browser");
        events = given;
        return { send: (text) => sent.push(JSON.parse(text)), close() {} };
      },
    },
    "mine",
    2,
  );
  const tell = (event: BrowserEvent) => events.message(JSON.stringify(event));
  browser.connect();
  events.open();
  browser.resize({ width: 390.4, height: 700 });
  tell({ type: "ready", available: true, threads: { mine: first, other: state("x", "x") } });
  return {
    ...{ browser, sent, tell },
    picture: () => events.message(Uint8Array.of(0xff, 0xd8, 1)),
    close: (code: number, reason?: string) => events.close(code, reason),
    /** What was sent since the last time. */
    news: () => sent.splice(0),
  };
}

test("only the tab that is shown is watched, and only again when it changes", () => {
  const { browser, news, tell } = open(state("a", "a", "b"));
  expect(news()).toEqual([
    { type: "open", token: "", scale: 2 },
    { type: "servers" },
    { type: "view", tab: "a", width: 390, height: 700 },
  ]);
  tell({ type: "thread", thread: "mine", state: state("a", "a", "b") });
  tell({ type: "thread", thread: "other", state: state(null) });
  browser.resize({ width: 390, height: 700 });
  expect(news()).toEqual([]);
  tell({ type: "thread", thread: "mine", state: state("b", "a", "b") });
  tell({ type: "thread", thread: "mine", state: state(null) });
  expect(news()).toEqual([
    { type: "view", tab: "b", width: 390, height: 700 },
    { type: "view", tab: null, width: 390, height: 700 },
  ]);
});

test("every picture is answered once, also one the phone skipped", () => {
  const { browser, news, picture, tell } = open(state("a", "a", "b"));
  for (let i = 0; i < 3; i++) picture();
  news();
  const [first, second, third] = browser.get().frames;
  expect(first.uri).toBe("data:image/jpeg;base64,/9gB");
  browser.drawn(second.id);
  expect(news()).toEqual([{ type: "ack" }, { type: "ack" }]);
  // The one on screen stays until the next can be seen.
  expect(browser.get().frames).toEqual([second, third]);
  browser.drawn(first.id);
  browser.drawn(second.id);
  expect(news()).toEqual([]);
  // The computer forgets the pictures of a page it no longer shows.
  tell({ type: "thread", thread: "mine", state: state("b", "a", "b") });
  expect(browser.get().frames).toEqual([]);
  news();
  browser.drawn(third.id);
  expect(news()).toEqual([]);
  picture();
  browser.drawn(browser.get().frames[0].id);
  expect(news()).toEqual([{ type: "ack" }]);
});

test("what the keyboard replaced goes to the page as keys and text", () => {
  const { browser, news } = open(state("a", "a"));
  news();
  browser.type("teh", "the ");
  const inputs = news().map((request) => request.type === "input" && request.input);
  expect(inputs).toMatchObject([
    { type: "key", key: "Backspace", action: "down", keyCode: 8 },
    { type: "key", key: "Backspace", action: "up" },
    { type: "key", key: "Backspace", action: "down" },
    { type: "key", key: "Backspace", action: "up" },
    { type: "text", text: "he " },
  ]);
});

test("a computer that turns its browser off says why, and nothing is sent any more", () => {
  const { browser, news, close } = open(state("a", "a"));
  close(1008, "Turned off");
  expect(browser.get()).toMatchObject({ isOpen: false, closed: { text: "Turned off", isLost: false } });
  news();
  browser.reload();
  expect(news()).toEqual([]);
});
