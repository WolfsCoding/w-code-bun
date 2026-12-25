import { chmod, mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";

/**
 * Puts stand-ins for the agents' CLIs first on the PATH of this process, so nothing a check starts
 * can reach the user's own ones and their sign-ins. They do nothing and fail.
 */
export async function noClis(folder: string) {
  const bin = join(folder, "no-clis");
  await mkdir(bin, { recursive: true });
  for (const name of ["claude", "codex"]) {
    await writeFile(join(bin, name + ".cmd"), "@exit /b 1\r\n");
    await writeFile(join(bin, name), "#!/bin/sh\nexit 1\n");
    await chmod(join(bin, name), 0o755);
  }
  // Windows may call it Path, and a second spelling would leave the first one in place.
  const key = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  process.env[key] = bin + delimiter + process.env[key];
}
