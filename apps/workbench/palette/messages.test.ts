import { expect, test } from "bun:test";
import type { Message } from "../../../packages/protocol";
import { createThread } from "../app/state";
import { parseQuery } from "./match";
import { searchThread, searchThreads } from "./messages";

const thread = (...messages: Message[]) => ({ ...createThread("codex", { project: "" }), messages });
const user = (text: string): Message => ({ role: "user", text });
const agent = (text: string): Message => ({ role: "assistant", text });
function hit(query: string, ...messages: Message[]) {
  const found = searchThread(thread(...messages), parseQuery(query));
  return (
    found && { ...found, marked: found.spans.map(({ start, end }) => found.excerpt.slice(start, end)) }
  );
}

test("the excerpt starts shortly before the match and names who wrote it", () => {
  const text =
    "A long introduction comes before the answer. The comet is\n\nclose. " + "More text. ".repeat(40);
  const found = hit("comet", user("Where is it?"), agent(text))!;
  expect(found.message).toBe(1);
  expect(found.excerpt).toStartWith("Agent: …the answer. The comet is close.");
  expect(found.excerpt.length).toBeLessThan(200);
  expect(found.marked).toEqual(["comet"]);
  expect(hit("where", user("Where is it?"))!.excerpt).toBe("You: Where is it?");
});

test("Markdown is read like the page shows it", () => {
  const found = hit("quick comet", agent("The **quick** [comet](https://example.com/hidden) flies."))!;
  expect(found.excerpt).toBe("Agent: The quick comet flies.");
  expect(found.find).toBe("quick comet");
  expect(hit("hidden", agent("The [comet](https://example.com/hidden)"))).toBeUndefined();
});

test("the words as typed come first, then whole words, then the latest message", () => {
  const phrase = agent("the limit order is set");
  const apart = agent("an order has a limit");
  expect(hit("limit order", phrase, apart)!.message).toBe(0);
  expect(hit("comet", agent("one comet"), agent("many comets"))!.message).toBe(0);
  expect(hit("comet", agent("one comet"), agent("a comet"))!.message).toBe(1);
});

test("the words have to stand in one message, and one or two letters do not start a search", () => {
  expect(hit("comet tail", agent("a comet"), agent("a tail"))).toBeUndefined();
  expect(hit('"comet tail"', agent("a comet and its tail"))).toBeUndefined();
});

test("steps are searched and errors are not", () => {
  const steps = { ...agent("Done."), workMessages: [{ stepIndex: 0, text: "Reading the comet." }] };
  expect(hit("comet", steps)!.excerpt).toBe("Agent: Reading the comet.");
  expect(hit("comet", { role: "error", text: "The comet failed." })).toBeUndefined();
});

test("a search over all threads stops when a newer one starts", async () => {
  const threads = [thread(agent("a comet")), thread(agent("nothing")), thread(user("comet?"))];
  const all = await searchThreads(threads, parseQuery("comet"), () => true);
  expect([...all!.keys()]).toEqual([threads[0].id, threads[2].id]);
  expect((await searchThreads(threads, parseQuery("co"), () => true))!.size).toBe(0);
});
