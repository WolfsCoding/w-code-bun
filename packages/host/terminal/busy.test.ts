import { expect, test } from "bun:test";
import { runsProgram, withGitParents } from "./busy";

const tree = (...list: [number, number, string][]) =>
  list.map(([pid, parent, name]) => ({ pid, parent, name }));

test("a shell is busy while it runs a program", () => {
  const all = tree(
    [10, 1, "powershell.exe"],
    [11, 10, "conhost.exe"],
    [20, 1, "cmd.exe"],
    [21, 20, "node.exe"],
  );
  expect(runsProgram(all, 10)).toBeFalse();
  expect(runsProgram(all, 20)).toBeTrue();
  expect(runsProgram(all, 99)).toBeFalse();
});

test("the second process of Git Bash is the shell itself", () => {
  const all = tree([10, 1, "bash.exe"], [11, 10, "bash.exe"]);
  expect(runsProgram(all, 10)).toBeFalse();
  expect(runsProgram([...all, ...tree([12, 11, "sleep.exe"])], 10)).toBeTrue();
  expect(runsProgram(tree([10, 1, "powershell.exe"], [11, 10, "powershell.exe"]), 10)).toBeTrue();
});

test("a program that Windows lost the parent of counts for its Git Bash", () => {
  const all = tree([10, 1, "bash.exe"], [11, 10, "bash.exe"], [12, 4000, "sleep.exe"]);
  expect(runsProgram(all, 10)).toBeFalse();
  const output = `      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND
     5691       1    5691         11  pty0      197608 16:07:49 /usr/bin/bash
S    5696    5691    5696         12  pty0      197608 16:07:55 /usr/bin/sleep
`;
  expect(runsProgram(withGitParents(all, output), 10)).toBeTrue();
});
