import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("a second check waits before loading TypeScript and keeps its arguments and exit code", async () => {
  const root = await mkdtemp(join(tmpdir(), "w-code-tsc-"));
  try {
    await Bun.write(join(root, "scripts/tsc.ts"), Bun.file(join(import.meta.dir, "tsc.ts")));
    await Bun.write(
      join(root, "node_modules/typescript-7/lib/tsc.js"),
      "console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = 2;",
    );
    const file = join(root, "node_modules/.cache/w-code-tsc.sqlite");
    await Bun.write(file, "");
    using lock = new Database(file);
    lock.run("BEGIN IMMEDIATE");
    const args = ["--noEmit", "--pretty", "false"];
    const child = Bun.spawn([process.execPath, "scripts/tsc.ts", ...args], {
      cwd: root,
      stderr: "pipe",
      stdout: "pipe",
      timeout: 5000,
    });
    try {
      const notice = await child.stderr.getReader().read();
      expect(new TextDecoder().decode(notice.value)).toContain("Waiting for another TypeScript check");
      expect(child.exitCode).toBeNull();
      lock.run("ROLLBACK");
      expect(await child.exited).toBe(2);
      expect(await new Response(child.stdout).json()).toEqual(args);
    } finally {
      if (child.exitCode === null) child.kill();
      await child.exited;
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
