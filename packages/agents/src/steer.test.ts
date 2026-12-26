import { expect, test } from "bun:test";
import { join } from "node:path";
import { runAgentWith, type AgentEvent, type Provider, type RunInput, type Steer } from ".";

const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");

// Runs the fake CLI and resolves `seen` as soon as an event matches.
function run(provider: Provider, mode: string, extra: Partial<RunInput> = {}) {
  const events: AgentEvent[] = [];
  const offers: (Steer | undefined)[] = [];
  const waiting: [(event: AgentEvent) => boolean, () => void][] = [];
  const promise = runAgentWith(
    {
      provider,
      cwd: import.meta.dir,
      prompt: "hi",
      access: "read-only",
      signal: new AbortController().signal,
      ask: async () => ({ allow: false }),
      steering: (steer) => offers.push(steer),
      ...extra,
    },
    (event) => {
      events.push(event);
      for (const [matches, resolve] of waiting) if (matches(event)) resolve();
    },
    [process.execPath, fake, provider, mode],
  );
  const seen = (matches: (event: AgentEvent) => boolean) =>
    new Promise<void>((resolve) => waiting.push([matches, resolve]));
  return { events, offers, promise, seen };
}
const texts = (events: AgentEvent[]) =>
  events.flatMap((event) => (event.type === "text" ? [event.value] : [])).join("");
const count = (events: AgentEvent[], type: string, value?: string) =>
  events.filter((event) => event.type === type && (value === undefined || event.value === value)).length;

test("a message sent while Claude works joins the turn, which ends with one result", async () => {
  const { events, offers, promise, seen } = run("claude", "steer");
  await seen((event) => event.type === "tool");
  expect(offers).toHaveLength(1);
  expect(offers[0]!("Use tabs")).toBeTrue();
  await promise;
  // The fake only answers a user message marked to join the running turn.
  expect(texts(events)).toBe("Steered: Use tabs");
  expect(events.filter((event) => event.type === "usage").map((event) => event.value)).toEqual([
    { input: 10, output: 5 },
  ]);
  expect(count(events, "status", "done")).toBe(1);
  // The turn withdrew the offer when its result arrived, and takes nothing after it.
  expect(offers.at(-1)).toBeUndefined();
  expect(offers[0]!("Too late")).toBeFalse();
});

test("a message Claude answers in a further turn keeps the run open for its approvals", async () => {
  const asked: string[] = [];
  const { events, offers, promise, seen } = run("claude", "steer-late", {
    access: "approval-required",
    // The request comes in the further turn. The first result ended nothing.
    ask: async (request) => {
      asked.push(request.name);
      expect(count(events, "usage")).toBe(1);
      expect(count(events, "status", "done")).toBe(0);
      expect(offers).toHaveLength(1);
      expect(offers[0]!("two")).toBeTrue();
      return { allow: true };
    },
  });
  await seen((event) => event.type === "text");
  expect(offers[0]!("one")).toBeTrue();
  await promise;
  expect(asked).toEqual(["Edit"]);
  expect(texts(events)).toBe("Answer to hi\n\nAnswer to one and two, edit made");
  expect(events.filter((event) => event.type === "usage").map((event) => event.value)).toEqual([
    { input: 10, output: 5 },
    { input: 30, output: 12 },
  ]);
  expect(count(events, "status", "done")).toBe(1);
  expect(events.at(-1)).toEqual({ type: "status", value: "done" });
});

test("Stop ends a run at once while a message waits for its answer", async () => {
  const stop = new AbortController();
  const { offers, promise, seen } = run("claude", "hang", { signal: stop.signal });
  await seen((event) => event.type === "session");
  expect(offers[0]!("one")).toBeTrue();
  stop.abort();
  expect(await promise.catch(String)).toBe("Error: Aborted");
  expect(offers.at(-1)).toBeUndefined();
});

test("a message sent as Codex dies is given back", async () => {
  const { offers, promise, seen } = run("codex", "steer-dies");
  const failure = promise.catch(String);
  await seen((event) => event.type === "text");
  expect(await offers[0]!("Use tabs")).toBeFalse();
  expect(await failure).toBe("Error: codex exited with code 3");
});

test("a message sent while Codex works joins the turn, and one after it is refused", async () => {
  const { events, offers, promise, seen } = run("codex", "steer");
  await seen((event) => event.type === "tool");
  expect(await offers[0]!("Use tabs")).toBeTrue();
  await promise;
  expect(texts(events)).toBe("Steered: Use tabs");
  expect(offers.at(-1)).toBeUndefined();
  expect(await offers[0]!("Too late")).toBeFalse();
});
