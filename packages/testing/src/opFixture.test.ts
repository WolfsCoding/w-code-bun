import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeOp } from "./opFixture";

test("the fixture preserves every CLI argument and detects corrupt log entries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "w-code-op-"));
  try {
    const path = "op://test/item/field name";
    const op = await fakeOp(dir, { [path]: "value" });
    expect(op.calls()).toEqual([]);
    const args = ["read", "--no-newline", path];
    const child = Bun.spawnSync([...op.command, ...args]);
    expect(child.exitCode).toBe(0);
    expect(child.stdout.toString()).toBe("value");
    expect(op.calls()).toStrictEqual([args]);
    const log = join(dir, "op.log");
    await writeFile(log, '["read"]\n["read",null]\n');
    expect(() => op.calls()).toThrow();
    await writeFile(log, "[");
    expect(() => op.calls()).toThrow(SyntaxError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
