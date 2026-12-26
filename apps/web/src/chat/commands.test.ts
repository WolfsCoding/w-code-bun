import { expect, test } from "bun:test";
import type { AgentCommand } from "@w-code/agents";
import type { Message } from "@w-code/contracts";
import { createThread, promptFor } from "../app/state";
import {
  commandBlock,
  fileSuggestions,
  foldersOf,
  isClear,
  skillText,
  suggestionsFor,
  type Suggestion,
} from "./commands";

const agent: AgentCommand[] = [
  { name: "compact", description: "Free up context", hint: "[instructions]" },
  { name: "tidy", description: "Tidy the code", skill: true },
  { name: "fork", description: "Not the composer's own" },
];
const project: Suggestion[] = ["tidy", "ship"].map((name) => ({ name, path: name + "/SKILL.md" }));
const names = (token: string, atStart = true, skillsWithCommands = true) =>
  suggestionsFor(token, project, agent, { atStart, skillsWithCommands, sideChats: true }).map(
    (item) => (item.agent ? "agent " : item.path ? "project " : "") + item.name,
  );

test("the agent's commands join the composer's own at the start of a message", () => {
  const own = ["model", "attach", "secret", "actions", "permissions", "fork", "side", "btw", "clear"];
  expect(names("/")).toEqual([...own, "agent compact", "agent tidy", "project ship"]);
  expect(names("/", false)).toEqual(["model", "attach", "secret", "project tidy", "project ship"]);
  expect(names("/", true, false)).not.toContain("agent tidy");
  expect(names("$")).toEqual(["project tidy", "project ship"]);
  const options = { atStart: true, skillsWithCommands: false, sideChats: false };
  expect(suggestionsFor("$", [], agent, options)).toMatchObject([{ name: "tidy", agent: true }]);
  expect(suggestionsFor("/side", [], agent, options)).toEqual([]);
  expect(suggestionsFor("/comp", [], agent, options)).toEqual([
    expect.objectContaining({ name: "compact", hint: "[instructions] · Free up context" }),
  ]);
});

test("the best name comes first, then descriptions, then loose letters", () => {
  expect(names("/cmp")).toEqual(["agent compact"]);
  expect(names("/context")).toEqual(["fork", "agent compact"]);
  expect(names("/s").slice(0, 2)).toEqual(["side", "project ship"]);
  expect(names("/MODEL")[0]).toBe("model");
  for (const token of ["/skill", "/skill:"])
    expect(names(token)).toEqual(["agent tidy", "project ship"]);
  expect(names("/skill:sh")).toEqual(["project ship"]);
  expect(names(":ti")).toEqual(["project tidy"]);
  expect(names("/nothing")).toEqual([]);
});

test("a file name is found in every folder, and a folder lists what is in it", () => {
  const paths = ["src/app/main.ts", "src/main.css", "docs/domain.md", "README.md"];
  const files = { paths, folders: foldersOf(paths) };
  const found = (
    query: string,
    open: string[] = [],
    listed: { path: string; directory: boolean }[] = [],
  ) => fileSuggestions(query, open, listed, files).map((item) => item.name);
  expect([...files.folders].sort()).toEqual(["docs", "src", "src/app"]);
  expect(found("main")).toEqual(["src/app/main.ts", "src/main.css", "docs/domain.md"]);
  expect(found("app")).toEqual(["src/app/", "src/app/main.ts"]);
  expect(found("src/m")).toEqual(["src/main.css"]);
  expect(found("", ["README.md"], [{ path: "src", directory: true }])).toEqual(["README.md", "src/"]);
  // Git ignores it, so only the folder knows.
  expect(found("build/o", [], [{ path: "build/out.js", directory: false }])).toEqual(["build/out.js"]);
});

test("a skill's text goes without the block it starts with", () => {
  expect(skillText("---\nname: ship\n---\n\nShip it.\n")).toBe("Ship it.");
  expect(skillText("\uFEFF---\r\nname: ship\r\n---\r\nShip it.")).toBe("Ship it.");
  expect(skillText("Ship it.\n---\nTwice.")).toBe("Ship it.\n---\nTwice.");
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
