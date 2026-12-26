import { expect, test } from "bun:test";
import { join } from "node:path";

test.if(process.platform === "win32")("a copied file is on the clipboard as a file", () => {
  const path = "C:\\Users\\Zoë\\orbit projects\\src\\日本.ts";
  const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "copyFile.fixture.ts"), path]);
  expect(run.stderr.toString()).toBe("");
  expect(JSON.parse(run.stdout.toString())).toEqual({ count: 1, path });
});
