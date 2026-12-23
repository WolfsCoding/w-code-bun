import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";

const fake = join(import.meta.dir, "fake-cli.ts");
const windows = process.platform === "win32";

/** The script that starts a fake CLI like an installed one. */
export function shim(provider: string, mode: string) {
  const command = `"${process.execPath}" "${fake}" ${provider} ${mode}`;
  return windows ? `@${command} %*\r\n` : `#!/bin/sh\nexec ${command} "$@"\n`;
}
/** Puts a fake CLI into the folder and returns its path. */
export async function fakeProgram(folder: string, name: string, provider: string, mode: string) {
  await mkdir(folder, { recursive: true });
  const path = join(folder, windows ? name + ".cmd" : name);
  await Bun.write(path, shim(provider, mode));
  await chmod(path, 0o755);
  return path;
}
