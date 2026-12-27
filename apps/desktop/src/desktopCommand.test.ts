import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { desktopCommand } from "./desktopCommand";

test("the desktop launcher uses the bundled command and never replaces an unrelated command", async () => {
  const home = mkdtempSync(join(tmpdir(), "w code launcher "));
  try {
    const entry = join(home, "command.js");
    writeFileSync(entry, "console.log(JSON.stringify(process.argv.slice(2)))");
    let path = "";
    const command = desktopCommand(entry, {
      home,
      bun: process.execPath,
      path: home,
      shell: "/bin/bash",
      windowsPath: async (folder, add) => {
        if (add) path = folder;
        return path;
      },
    });
    expect((await command("status")).installedPath).toBeUndefined();
    const { installedPath: file } = await command("install");
    expect(file).toBeDefined();
    const args =
      process.platform === "win32"
        ? [process.env.ComSpec!, "/d", "/c", ".\\w-code.cmd", "open", "test"]
        : [file!, "open", "test"];
    const result = Bun.spawnSync(args, { cwd: join(home, ".local", "bin"), windowsHide: true });
    if (result.exitCode) throw Error(result.stderr.toString());
    expect(result.stdout.toString().trim()).toBe('["open","test"]');
    expect((await command("addToPath")).added).toBe(true);
    expect((await command("status")).added).toBe(true);
    await command("remove");
    expect(existsSync(file!)).toBeFalse();
    writeFileSync(file!, "another launcher");
    expect((await command("status")).shadowedBy).toBe(file!);
    await expect(command("install")).rejects.toThrow("already installed");
    await expect(command("remove")).rejects.toThrow("left untouched");
    expect(readFileSync(file!, "utf8")).toBe("another launcher");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
