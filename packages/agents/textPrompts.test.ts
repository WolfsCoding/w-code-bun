import { expect, test } from "bun:test";
import {
  cleanCommit,
  cleanSuggestion,
  cleanTitle,
  commitPrompt,
  limitMessage,
  limitSection,
  PATCH_LIMIT,
  suggestionPrompt,
  titlePrompt,
} from "./textPrompts";

test("a title is one short line without quotes or trailing punctuation", () => {
  expect(cleanTitle('"Case-insensitive search."\nSecond line')).toBe("Case-insensitive search");
  expect(cleanTitle("“Search   casing”.")).toBe("Search casing");
  expect(cleanTitle("`Trim tags`")).toBe("Trim tags");
  expect(cleanTitle('Fix "quoted" tags')).toBe('Fix "quoted" tags');
  expect(cleanTitle("Why is search slow?")).toBe("Why is search slow");
  const long = cleanTitle("👩‍👩‍👧 ".repeat(60))!;
  expect(long.length).toBeLessThanOrEqual(120);
  expect(long).toEndWith("👩‍👩‍👧...");
  for (const empty of ["", '""', " . ", "Title", "New thread"])
    expect(cleanTitle(empty)).toBeUndefined();
});

test("the title prompt holds the message, and the user's instructions replace the style rules", () => {
  const plain = titlePrompt({ message: "Make search ignore case", project: "Orbit" });
  expect(plain).toEndWith("User message:\nMake search ignore case");
  expect(plain).toContain("2-4 words");
  expect(plain).toContain('project name ("Orbit")');
  expect(plain).not.toContain("previous title");
  const own = titlePrompt({ message: "Hi", instructions: " Use German. ", previous: 'The "old" one' });
  expect(own).toEndWith("Title instructions from the user:\nUse German.");
  expect(own).not.toContain("2-4 words");
  expect(own).toContain('The previous title was "The \\"old\\" one"');
});

test("only a suggestion with words in it is offered", () => {
  expect(suggestionPrompt("user: Hi\n\nassistant: Hello")).toEndWith("user: Hi\n\nassistant: Hello");
  expect(cleanSuggestion(" Now run\nthe tests ")).toBe("Now run the tests");
  for (const none of ["", " - ", "…", "word ".repeat(100)]) expect(cleanSuggestion(none)).toBe("");
});

test("long text is cut without leaving half an emoji", () => {
  expect(limitSection("short", 10)).toBe("short");
  expect(limitSection("abc😀def", 4)).toBe("abc\n\n[truncated]");
  const message = limitMessage("😀".repeat(3000) + "end", 1000);
  expect(message.length).toBeLessThanOrEqual(1000);
  expect(message).toEndWith("end");
  expect(message).toContain("[Content truncated]");
  expect(message.isWellFormed()).toBeTrue();
});

const change = { branch: "main", files: ["M a.ts"], patch: "+two", recent: ["fix: trim tags"] };

test("the commit prompt follows the chosen style and holds nothing but the change", () => {
  const own = commitPrompt({ ...change, style: "repository", instructions: "Rhyme." });
  expect(own).toContain("Recent commit subjects:\nfix: trim tags");
  expect(own).not.toContain("Rhyme.");
  expect(own).toEndWith("Branch: main\n\nChanged files:\nM a.ts\n\nPatch:\n+two");
  const first = commitPrompt({ ...change, recent: [], style: "repository" });
  expect(first).not.toContain("Additional instructions:");
  const conventional = commitPrompt({ ...change, style: "conventional" });
  expect(conventional).toContain("Use Conventional Commits");
  expect(conventional).not.toContain("trim tags");
  expect(commitPrompt({ ...change, style: "custom", instructions: " Rhyme. " })).toContain(
    "Additional instructions:\nRhyme.\n",
  );
});

test("a large change is trimmed before it is sent", () => {
  const files = Array.from({ length: 2000 }, (_, i) => "M src/file" + i + ".ts");
  const prompt = commitPrompt({ ...change, files, patch: "x".repeat(200_000), style: "conventional" });
  expect(prompt.length).toBeLessThan(PATCH_LIMIT + 8_000);
  expect(prompt).toEndWith("x\n\n[truncated]");
  expect(prompt).not.toContain("file1999.ts");
});

test("a commit message has a short subject and an optional body", () => {
  expect(cleanCommit({ subject: " Ignore case in search.\nmore", body: "" })).toBe(
    "Ignore case in search",
  );
  expect(cleanCommit({ subject: "Trim", body: "\n- one\n- two\n" })).toBe("Trim\n\n- one\n- two");
  expect(cleanCommit({ subject: "word ".repeat(40), body: "" })!.length).toBeLessThanOrEqual(72);
  expect(cleanCommit({ subject: " . ", body: "text" })).toBeUndefined();
});
