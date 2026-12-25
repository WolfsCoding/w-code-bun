import { basename, dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Workspace } from "@w-code/workspace";
import { native } from "@w-code/workspace/locate";
import { inside } from "./replyImage";

/** A file outside the project, held to what holds for a file in one: no link and no `.git`. */
export const outsideFile = (path: string) => new Workspace(dirname(path)).existingFile(basename(path));

/**
 * The file a reply names with a path relative to `root`, a full path or a file URL. `path` is its
 * name in `root`, or undefined when it is outside, which only `anywhere` allows.
 */
export function replyFile(root: string, named: unknown, anywhere: boolean) {
  if (typeof named !== "string" || !named || named.includes("\0")) throw Error("Invalid path");
  const file = resolve(root, /^file:/i.test(named) ? fileURLToPath(named) : native(named));
  const project = inside(root, file);
  // Windows signs in to a server named in a path, so the text of a reply must not reach one.
  if (/^[\\/]{2}/.test(file) && !project) throw Error("Network paths are not opened.");
  if (project) return { file, path: relative(root, file).replaceAll(sep, "/") };
  if (!anywhere) throw Error("This file is not in the project.");
  return { file: outsideFile(file), path: undefined };
}
