import { expect, test } from "bun:test";
import { linkedModel, promptLink, readPromptLink, visiblePrompt } from "./promptLinks";

const query = (values: Record<string, string>) => "w-code://new?" + new URLSearchParams(values);

test("characters a reader cannot see are removed and counted", () => {
  const tagged = "rate me" + String.fromCodePoint(0xe0041, 0xe0042);
  expect(visiblePrompt(`a\u200Bb\u202Ec\uFEFF${tagged}`)).toEqual({ text: "abcrate me", hidden: 5 });
  expect(visiblePrompt("a\u2028b\r\nc")).toEqual({ text: "a\nb\nc", hidden: 0 });
  expect(visiblePrompt("x\u200Dy")).toEqual({ text: "xy", hidden: 1 });
  for (const emoji of ["👩‍💻", "👩🏽‍💻", "❤️‍🔥", "👨‍👩‍👧"])
    expect(visiblePrompt(emoji)).toEqual({ text: emoji, hidden: 0 });
});

test("a prompt of several lines keeps its first indentation", () => {
  expect(visiblePrompt("\n    if ready:\n        go()\n").text).toBe("    if ready:\n        go()");
  expect(visiblePrompt("  Rate me  ").text).toBe("Rate me");
});

test("a link reads back as it was written", () => {
  const prompt = "Fix “50%” & the + sign?\n\n#2 = done ❤️‍🔥";
  expect(readPromptLink(promptLink(prompt)!)).toMatchObject({ text: prompt, hidden: 0 });
  const context = { repository: "acme/orbit.js", provider: "claude", model: "claude-opus-5-5" };
  expect(readPromptLink(promptLink("Hi", context)!)).toEqual({ text: "Hi", hidden: 0, ...context });
  // Browsers may add the slash.
  expect(readPromptLink("w-code://new/?prompt=Hi").text).toBe("Hi");
  expect(promptLink(" \u200B ")).toBeUndefined();
  expect(promptLink("x".repeat(8001))).toBeUndefined();
});

test("repositories and pull requests are read only from GitHub", () => {
  const repository = (repo: string) => readPromptLink(query({ prompt: "Hi", repo })).repository;
  for (const repo of [
    "acme/orbit",
    "https://github.com/acme/orbit.git",
    "http://www.github.com/acme/orbit/",
  ])
    expect(repository(repo)).toBe("acme/orbit");
  for (const repo of [
    "acme",
    "acme/..",
    "-u/orbit",
    "https://github.com/acme/orbit/issues/1",
    "https://github.com@evil.test/acme/orbit",
    "https://evil.test/acme/orbit",
    "file:///acme/orbit",
    "ext::sh/x",
  ])
    expect(() => repository(repo)).toThrow("This link names a repository W Code cannot read.");
  const pull = "https://github.com/acme/orbit/pull/12";
  for (const pr of ["acme/orbit/12", "acme/orbit#12", pull])
    expect(readPromptLink(query({ prompt: "Fix it", pr }))).toMatchObject({
      text: "Fix it\n\n" + pull,
      repository: "acme/orbit",
    });
  expect(readPromptLink(query({ pr: "acme/orbit#12" })).text).toBe(pull);
  expect(() => readPromptLink(query({ pr: "https://evil.test/a/b/pull/1" }))).toThrow("pull request");
});

test("a link without a readable prompt is refused", () => {
  expect(() => readPromptLink("w-code://new?repo=a/b")).toThrow("This link has no prompt.");
  expect(() => readPromptLink(query({ prompt: "\u200B\u200B" }))).toThrow("only hidden characters");
  expect(() => readPromptLink(query({ prompt: "x".repeat(8001) }))).toThrow("longer than");
  expect(() => readPromptLink("w-code://other?prompt=Hi")).toThrow("cannot read this link");
});

test("a model that is not here gives way to a default, with a note", () => {
  const live = { claude: [{ id: "claude-opus-5-5", name: "Opus 5.5" }] };
  const both = { claude: true, codex: true };
  const ask = (values: object, available = both) =>
    linkedModel({ text: "Hi", hidden: 0, ...values }, available, live);
  expect(ask({})).toEqual({ choice: {} });
  expect(ask({ provider: "claude", model: "opus 5.5" })).toEqual({
    choice: { provider: "claude", model: "claude-opus-5-5" },
  });
  expect(ask({ provider: "claude", model: "opus 1" })).toEqual({
    choice: { provider: "claude", model: "" },
    note: "The link asked for opus 1, which Claude Code does not offer here, so its default model is used.",
  });
  for (const provider of ["codex", "constructor"])
    expect(ask({ provider }, { claude: true, codex: false })).toMatchObject({
      choice: {},
      note: expect.stringContaining("not set up here"),
    });
});
