import { expect, test } from "bun:test";
import { foundShells } from "./shells";

const env = {
  SystemRoot: "C:\\Windows",
  ProgramFiles: "C:\\Program Files",
  LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
};
const wsl = "C:\\Windows\\System32\\wsl.exe";
const names = (files: string[], distribution = false) =>
  foundShells(
    env,
    true,
    (path) => files.includes(path),
    () => distribution,
  ).map((shell) => shell.name);

test.if(process.platform === "win32")("Windows offers the shells that are installed", () => {
  const store = "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe";
  const git = "C:\\Users\\me\\AppData\\Local\\Programs\\Git\\bin\\bash.exe";
  expect(names([])).toEqual(["PowerShell", "Command Prompt"]);
  expect(names([store, git, wsl], true)).toEqual([
    "PowerShell",
    "Command Prompt",
    "PowerShell 7",
    "Git Bash",
    "WSL",
  ]);
  // Windows has wsl.exe before any distribution is installed.
  expect(names([wsl])).toEqual(["PowerShell", "Command Prompt"]);
  const both = ["C:\\Program Files\\PowerShell\\7\\pwsh.exe", store];
  const [, , pwsh] = foundShells(
    env,
    true,
    (path) => both.includes(path),
    () => false,
  );
  expect(pwsh.argv).toEqual([both[0], "-NoLogo", "-NoProfile"]);
});
test("other systems offer the login shell unless it is a relative path", () => {
  expect(foundShells({ SHELL: "/bin/zsh" }, false)).toEqual([
    { name: "Shell", argv: ["/bin/zsh", "-i"] },
  ]);
  expect(foundShells({ SHELL: "zsh" }, false)[0].argv[0]).toBe("/bin/sh");
});
