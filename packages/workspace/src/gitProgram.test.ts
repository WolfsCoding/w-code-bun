import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitProgram } from "./gitProgram";

test.if(process.platform === "win32")("Git starts without the launcher of Git for Windows", () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wcb-git-")));
  const { PATH, MSYSTEM } = process.env;
  const launcher = join(root, "cmd", "git.exe");
  const program = join(root, "mingw64", "bin", "git.exe");
  try {
    for (const file of [launcher, program]) {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, "");
    }
    process.env.PATH = join(root, "cmd");
    delete process.env.MSYSTEM;
    expect(gitProgram()).toBe(program);
    process.env.MSYSTEM = "MINGW64";
    expect(gitProgram()).toBe(launcher);
    delete process.env.MSYSTEM;
    rmSync(program);
    expect(gitProgram()).toBe(launcher);
  } finally {
    process.env.PATH = PATH;
    if (MSYSTEM === undefined) delete process.env.MSYSTEM;
    else process.env.MSYSTEM = MSYSTEM;
    rmSync(root, { recursive: true, force: true });
  }
});
