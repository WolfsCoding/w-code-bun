import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import type { AgentEvent, AgentRequest, RunAccess } from "@w-code/agents";
import { createReplies } from "./agentReplies";
import { approvals } from "./approvals";

const request = (id: string, more: Partial<AgentRequest> = {}): AgentRequest => ({
  ...{ id, name: "Command", detail: "bun test", session: "this exact command", grant: "test" },
  ...more,
});
function setup() {
  const remembered = approvals(new Database(":memory:"));
  function turn({
    thread = "t1",
    access = "approval-required" as RunAccess,
    root = "/a",
    fresh = false,
  }) {
    const events: AgentEvent[] = [];
    const channel = createReplies(
      new AbortController().signal,
      (event) => events.push(event),
      remembered.forTurn(thread, access, root, fresh),
    );
    return { ...channel, events };
  }
  /** Whether a turn asks the user for the request. */
  function asks(where: Parameters<typeof turn>[0], what = request("later")) {
    const { ask, waiting } = turn(where);
    void ask(what);
    return waiting();
  }
  return { remembered, turn, asks };
}

test("an answer for the session holds in that thread until its permissions, folder or session change", async () => {
  for (const change of [
    { access: "auto-accept-edits" as const },
    { root: "/b" },
    { fresh: true },
    { thread: "t2" },
  ]) {
    const { turn, asks } = setup();
    const first = turn({});
    const answer = first.ask(request("1"));
    // The page gets what is covered, not the key to it.
    expect(first.events).toEqual([
      {
        type: "approval",
        value: { id: "1", name: "Command", detail: "bun test", session: "this exact command" },
      },
    ]);
    first.respond("1", { allow: true, remember: "session" });
    expect(await answer).toMatchObject({ allow: true });
    expect(await first.ask(request("2"))).toEqual({ allow: true });
    expect(asks({})).toBeFalse();
    expect(asks({}, request("other", { grant: "deploy" }))).toBeTrue();
    expect(asks({}, request("once", { grant: undefined }))).toBeTrue();
    expect(asks(change)).toBeTrue();
    if (!change.thread) expect(asks({})).toBeTrue();
  }
});

test("approving once or declining remembers nothing, and a deleted thread is forgotten", () => {
  const { remembered, turn, asks } = setup();
  const { ask, respond } = turn({});
  void ask(request("1"));
  respond("1", { allow: true });
  void ask(request("2"));
  respond("2", { allow: false, remember: "session" });
  expect(asks({})).toBeTrue();
  void ask(request("3"));
  respond("3", { allow: true, remember: "session" });
  expect(asks({})).toBeFalse();
  remembered.forget("t1");
  expect(asks({})).toBeTrue();
});

test("the cards that already wait for the same are answered too", async () => {
  const { turn } = setup();
  const { ask, respond, waiting, events } = turn({});
  const answers = [ask(request("1")), ask(request("2")), ask(request("3", { grant: "deploy" }))];
  respond("1", { allow: true, remember: "session" });
  expect(await answers[1]).toEqual({ allow: true });
  expect(events.flatMap((event) => (event.type === "resolved" ? event.value : []))).toEqual(["1", "2"]);
  expect(waiting()).toBeTrue();
});

test("a project keeps a tool of W Code in every thread and mode until it is taken back", () => {
  const { remembered, turn, asks } = setup();
  const project = { id: "p", tool: "start_thread", outside: false };
  const call = (id: string, more = {}) => request(id, { grant: id, project: { ...project, ...more } });
  const { ask, respond } = turn({});
  void ask(call("1"));
  respond("1", { allow: true, remember: "project" });
  expect(remembered.list()).toMatchObject([{ project: "p", tool: "start_thread", outside: false }]);
  const elsewhere = { thread: "t2", access: "auto-accept-edits" as const, root: "/b" };
  expect(asks(elsewhere, call("2"))).toBeFalse();
  // What reaches outside W Code, other tools and other projects still ask.
  expect(asks(elsewhere, call("3", { outside: true }))).toBeTrue();
  expect(asks(elsewhere, call("4", { tool: "update_project" }))).toBeTrue();
  expect(asks(elsewhere, call("5", { id: "q" }))).toBeTrue();
  // A request without a project cannot get a wider answer than its card offered.
  void ask(request("6"));
  respond("6", { allow: true, remember: "project" });
  expect(remembered.list()).toHaveLength(1);
  expect(remembered.revoke(remembered.list()[0])).toEqual([]);
  expect(asks(elsewhere, call("7"))).toBeTrue();
});
