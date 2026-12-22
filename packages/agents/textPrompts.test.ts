import { expect, test } from "bun:test";
import { cleanTitle, limitMessage, limitSection, titlePrompt } from "./textPrompts";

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

test("long text is cut without leaving half an emoji", () => {
  expect(limitSection("short", 10)).toBe("short");
  expect(limitSection("abc😀def", 4)).toBe("abc\n\n[truncated]");
  const message = limitMessage("😀".repeat(3000) + "end", 1000);
  expect(message.length).toBeLessThanOrEqual(1000);
  expect(message).toEndWith("end");
  expect(message).toContain("[Content truncated]");
  expect(message.isWellFormed()).toBeTrue();
});
