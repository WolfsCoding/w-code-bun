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

test("a bare file name can be any path", () => {
  for (const path of [
    "./src/index.ts",
    "../../package.json",
    "/home/me/app/src/index.ts",
    "C:\\repo\\src\\App.tsx",
    "~/.zshrc",
    ".gitignore",
    "./.eslintrc.json",
    "src/日本語.ts",
    "docs/cafe\u0301.md",
    "(auth)/[slug]/page.tsx",
    "[[...slug]].tsx",
    "+page.svelte",
    "$postId.tsx",
  ])
    expect(fenceTitle(path + " {1,3}")).toBe(path);
  expect(fenceTitle("(Next.js 15) [Node.js 22] +1.5 $1.5M app/page.tsx")).toBe("app/page.tsx");
  for (const meta of ["... metadata", "https://a.example/b.ts", "v1.2.3", "--open=a.ts"])
    expect(fenceTitle(meta)).toBeUndefined();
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
