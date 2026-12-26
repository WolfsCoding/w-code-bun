import { expect, test } from "bun:test";
import { fencePath, fenceShell, fenceTitle, shellCommand } from "./fence";

test("reads the file a code block names", () => {
  expect(fenceTitle('title="src/my file.ts" {1,3}')).toBe("src/my file.ts");
  expect(fenceTitle("filename='a.py'")).toBe("a.py");
  expect(fenceTitle("showLineNumbers src/search.ts")).toBe("src/search.ts");
  expect(fenceTitle(".github/workflows/ci.yml")).toBe(".github/workflows/ci.yml");
  expect(fenceTitle(".5")).toBeUndefined();
  expect(fenceTitle('title=" "')).toBeUndefined();
  expect(fenceTitle("{1,3}")).toBeUndefined();
  expect(fenceTitle()).toBeUndefined();
});

test("a block has the colors of its language, then of its file", () => {
  expect(fencePath("TypeScript")).toBe("code.ts");
  expect(fencePath("bash")).toBe("code.sh");
  expect(fencePath("", "src/search.ts")).toBe("src/search.ts");
  expect(fencePath("")).toBe("code.txt");
});

test("only a plain line for a shell can run", () => {
  expect(shellCommand("bash", "bun test\n")).toBe("bun test");
  for (const [language, text] of [
    ["ts", "bun test\n"],
    ["bash", "\n"],
    ["bash", "cd a\nbun test\n"],
    ["bash", "bun test \\\n"],
    ["bash", "echo a\rrm b\n"],
    ["bash", "echo \u202etxt.exe\n"],
    ["bash", "echo\u200b a\n"],
  ])
    expect(shellCommand(language, text)).toBeUndefined();
});

test("a block runs in a shell that reads it", () => {
  const found = ["PowerShell", "Command Prompt", "Git Bash"];
  expect(fenceShell(found, "sh")).toBe("Git Bash");
  expect(fenceShell(found, "pwsh")).toBe("PowerShell");
  expect(fenceShell(["zsh"], "sh")).toBeUndefined();
});
