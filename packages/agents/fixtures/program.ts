import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Provider } from "../providers";

const fake = join(import.meta.dir, "fake-cli.ts");

/** Puts a fake CLI into the folder that starts like an installed one, and returns its path. */
export async function fakeProgram(folder: string, name: string, provider: Provider, mode: string) {
  await mkdir(folder, { recursive: true });
  const windows = process.platform === "win32";
  const path = join(folder, windows ? name + ".cmd" : name);
  const command = `"${process.execPath}" "${fake}" ${provider} ${mode}`;
  await Bun.write(path, windows ? `@${command} %*\r\n` : `#!/bin/sh\nexec ${command} "$@"\n`);
  await chmod(path, 0o755);
  return path;
}
