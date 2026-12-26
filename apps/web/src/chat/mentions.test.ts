import { expect, test } from "bun:test";
import { mentionLink } from "@w-code/contracts/mentions";
import type { Project } from "@w-code/contracts";
import { createThread } from "../app/state";
import { expandMentions, tokenBefore, transcript } from "./mentions";
import { attachedFolders } from "./attachments";
import { steerBlock } from "./queue";

const comet = { id: "C:\\code\\comet", root: "C:\\code\\comet", name: "comet" } as Project;
const login = {
  ...createThread("claude", { project: comet.id }),
  id: "login",
  title: "Fix the login loop",
  messages: [
    { role: "user" as const, text: "Why does it loop?" },
    { role: "error" as const, text: "Stopped" },
    { role: "assistant" as const, text: "The cookie expires at once." },
  ],
};

test("the agent reads the conversation, the folder and the model ID behind a mention", () => {
  const thread = mentionLink(login.title, { kind: "thread", id: login.id });
  const text = [
    "Compare " + thread + " with",
    mentionLink("comet", { kind: "project", id: comet.root }),
    "using " + mentionLink("Opus 5.6", { kind: "model", provider: "claude", id: "claude-opus-5-6" }),
    "and " + mentionLink("Trim", { kind: "pull", repository: "north/orbit", number: 12 }),
    "then " + thread,
  ].join(" ");
  const prompt = expandMentions(text, [login], [comet]);
  expect(prompt.split("\n\n")[0]).toBe(
    "Compare @Fix the login loop with @comet using @Opus 5.6 and " +
      "[#12 Trim](https://github.com/north/orbit/pull/12) then @Fix the login loop",
  );
  expect(prompt).toContain(
    'Referenced thread "Fix the login loop" in project "comet" (`C:\\code\\comet`)',
  );
  expect(prompt).toContain("user: Why does it loop?\n\nassistant: The cookie expires at once.");
  expect(prompt).not.toContain("Stopped");
  expect(prompt.split("<thread>")).toHaveLength(2);
  expect(prompt).toContain('Referenced project "comet": `C:\\code\\comet`');
  expect(prompt).toContain("provider `claude` (Claude Code), model ID `claude-opus-5-6`");
  expect(expandMentions(thread, [], [])).toContain("no longer available");
  expect(expandMentions("Plain #12 text", [], [])).toBe("Plain #12 text");
});

test("a long conversation keeps its start and its end within the limit", () => {
  const messages = [
    { role: "user" as const, text: "First request" },
    { role: "assistant" as const, text: "x".repeat(50000) + "last words" },
  ];
  const text = transcript({ messages }, 6000);
  expect(text.length).toBeLessThanOrEqual(6000);
  expect(text).toStartWith("user: First request");
  expect(text).toEndWith("last words");
});

test("a mentioned project is a folder the agent may read", () => {
  const text = "Look at " + mentionLink("comet", { kind: "project", id: comet.root });
  expect(attachedFolders({ text })).toEqual([comet.root]);
  expect(steerBlock({ provider: "claude" }, { text })).toBeDefined();
  expect(steerBlock({ provider: "claude", folders: [comet.root] }, { text })).toBeUndefined();
});

test("the menu opens on the word before the cursor", () => {
  const at = (text: string) => tokenBefore(text, text.length);
  expect(at("see @src/a")).toBe("@src/a");
  expect(at("see #12")).toBe("#12");
  expect(at("\n#")).toBe("#");
  expect(at("请看，#12")).toBe("#12");
  expect(at("see (#12")).toBe("#12");
  expect(at("do :ship-it")).toBe(":ship-it");
  for (const text of [
    "",
    "\n",
    "## ",
    "a#12",
    "#12 ",
    "mail me@x",
    "##",
    "看，#12，再",
    "ok :)",
    "10:30",
  ])
    expect(at(text)).toBe("");
  expect(tokenBefore("@src rest", 4)).toBe("@src");
});

test("the menu opens after a bracket and full-width punctuation", () => {
  const at = (text: string) => tokenBefore(text, text.length);
  expect(at("look (@src/a")).toBe("@src/a");
  expect(at("look (#12")).toBe("#12");
  expect(at("(@app/(home)/a")).toBe("@app/(home)/a");
  expect(at("请看，@src")).toBe("@src");
  expect(at("（$review")).toBe("$review");
  for (const text of ["(@src/a.ts)", "(/usr", "f(a@b"]) expect(at(text)).toBe("");
});

test("a price is not a skill", () => {
  const at = (text: string) => tokenBefore(text, text.length);
  for (const text of ["$5", "$9.99", "$1,000", "$10k", "$5-10", "$20/month", "($5)", "$1.5M."])
    expect(at("for " + text)).toBe("");
  expect(at("$1password")).toBe("$1password");
  expect(at("$3d-tools")).toBe("$3d-tools");
});
