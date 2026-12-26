import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const builds = ["ucrt64", "clangarm64", "mingw64", "mingw32"];

/**
 * Git for Windows puts a launcher on PATH that starts Git as a second process for every call. With
 * MSYSTEM set, Git does not add its own tools to PATH, so hooks would miss them without the launcher.
 */
export function gitProgram() {
  const found = Bun.which("git", { PATH: process.env.PATH }) ?? "git";
  if (process.platform !== "win32" || process.env.MSYSTEM) return found;
  const folder = dirname(found);
  if (!/^(cmd|bin)$/i.test(basename(folder))) return found;
  return (
    builds
      .map((build) => join(dirname(folder), build, "bin", "git.exe"))
      .find((file) => existsSync(file)) ?? found
  );
}
