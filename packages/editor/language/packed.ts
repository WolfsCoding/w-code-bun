import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Writes a worker's script to the generated folder, gzipped. */
export function writePacked(name: string, source: string) {
  const bytes = Bun.gzipSync(source, { level: 6 });
  const path = join(import.meta.dir, "generated", name);
  if (existsSync(path) && readFileSync(path).equals(bytes)) return;
  const temp = path + "." + crypto.randomUUID() + ".tmp";
  writeFileSync(temp, bytes);
  try {
    renameSync(temp, path);
  } catch {
    // Windows does not replace a file that a running dev server serves, but it can be written to.
    writeFileSync(path, bytes);
    rmSync(temp);
  }
}
