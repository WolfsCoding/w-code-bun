import { expect, test } from "bun:test";
import type { AgentCommand } from "../../../packages/agents";
import type { Message } from "../../../packages/protocol";
import { createThread, promptFor } from "../app/state";
import { commandBlock, isClear, suggestionsFor, type Suggestion } from "./commands";

const agent: AgentCommand[] = [
  { name: "compact", description: "Free up context", hint: "[instructions]" },
  { name: "tidy", description: "Tidy the code", skill: true },
  { name: "fork", description: "Not the composer's own" },
];
const project: Suggestion[] = ["tidy", "ship"].map((name) => ({ name, path: name + "/SKILL.md" }));
const names = (token: string, atStart = true, skillsWithCommands = true) =>
  suggestionsFor(token, project, agent, { atStart, skillsWithCommands }).map(
    (item) => (item.agent ? "agent " : item.path ? "project " : "") + item.name,
  );

test("the agent's commands join the composer's own at the start of a message", () => {
  const own = ["model", "attach", "actions", "permissions", "fork", "side"];
  expect(names("/")).toEqual([...own, "clear", "agent compact", "agent tidy", "project ship"]);
  expect(names("/", false)).toEqual([...own, "project tidy", "project ship"]);
  expect(names("/", true, false)).not.toContain("agent tidy");
  expect(names("$")).toEqual(["project tidy", "project ship"]);
  expect(suggestionsFor("$", [], agent, { atStart: true, skillsWithCommands: false })).toMatchObject([
    { name: "tidy", agent: true },
  ]);
  expect(suggestionsFor("/comp", [], agent, { atStart: true, skillsWithCommands: true })).toEqual([
    expect.objectContaining({ name: "compact", hint: "[instructions] · Free up context" }),
  ]);
});

test("/clear hides the earlier conversation from the next session and from later ones", () => {
  const say = (text: string, more: Partial<Message> = {}): Message => ({ role: "user", text, ...more });
  const thread = { ...createThread("claude", { project: "p" }), messages: [say("Old secret plan")] };
  expect(isClear(" /clear\n")).toBeTrue();
  expect(isClear("/clear the cache")).toBeFalse();
  expect(promptFor(thread, "Go")).toContain("Old secret plan");
  expect(promptFor({ ...thread, fresh: true }, "Go")).toBe("Go");
  // The new session ended early, or the thread was forked: only what came after /clear goes along.
  const later = { ...thread, messages: [...thread.messages, say("New plan", { fresh: true })] };
  expect(promptFor(later, "Go")).toContain("New plan");
  expect(promptFor(later, "Go")).not.toContain("Old secret plan");
});

test("a command waits until the agent knows the thread's conversation", () => {
  const thread = createThread("codex", { project: "p" });
  expect(commandBlock(thread)).toBeUndefined();
  const forked = { ...thread, messages: [{ role: "user" as const, text: "Hi" }] };
  expect(commandBlock(forked)).toContain("Send a message first");
  expect(commandBlock({ ...forked, sessionId: "s" })).toBeUndefined();
  expect(commandBlock({ ...forked, fresh: true })).toBeUndefined();
});
