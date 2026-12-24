import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";

const windows = process.platform === "win32";

/** What a shell calls a file, as a path of this computer. Git Bash prints C:\ as /c/, WSL as /mnt/c/. */
export function native(text: string) {
  const path = text.replace(/^~(?=[\\/])/, () => homedir());
  return windows ? path.replace(/^\/(?:mnt\/)?([a-z])\//i, "$1:/") : path;
}

/**
 * The workspace files that text from a terminal names, null where it names none. A relative path
 * is read from `folders` in order. Nothing outside the root is touched, not even to look, since
 * a program can print any path, a network share included.
 */
export function locateFiles(
  root: string,
  isFile: (path: string) => boolean,
  texts: string[],
  folders: string[],
) {
  const bases = [...folders.map((folder) => resolve(root, native(folder))), root];
  return texts.map((text) => {
    for (const base of bases) {
      const inside = relative(root, resolve(base, native(text)));
      if (!inside || inside === ".." || inside.startsWith(".." + sep) || isAbsolute(inside)) continue;
      const path = inside.replaceAll(sep, "/");
      try {
        // Windows finds a file under any spelling. The open tab needs the one on disk.
        if (isFile(path))
          return relative(root, realpathSync.native(resolve(root, inside))).replaceAll(sep, "/");
      } catch {
        // Not a file of this workspace, or not from this folder.
      }
    }
    return null;
  });
}
