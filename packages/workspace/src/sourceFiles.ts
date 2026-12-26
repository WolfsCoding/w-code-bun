import { readdirSync, readFileSync, realpathSync, statSync, type Stats } from "node:fs";
import { join, relative, isAbsolute, sep } from "node:path";
import type { SourceFolder, SourceReply, SourceRequest } from "@w-code/contracts/sourceFiles";

// Declaration files of large packages pass the editor's 1 MiB limit.
const MAX_FILE = 8 * 1024 * 1024;
const MAX_REPLY = 24 * 1024 * 1024;
const MAX_PATHS = 20_000;
const MAX_TREE = 20_000;
// A byte order mark stays in the text, as in the editor's own reads, so offsets agree.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
// Windows also opens .git by its short name, and a colon names a stream of a file.
const hidden = (part: string) => /^(\.git|git~\d+)$/i.test(part) || part.includes(":");
const stampOf = (stat: Stats) => stat.mtimeMs + ":" + stat.size;

// Read-only, for language services. Unlike the editor's own reads this reaches node_modules
// and follows links, as package managers link packages, but only to targets inside the root.
export function sourceFiles(root: string, request: SourceRequest): SourceReply {
  const { read = [], list = [], tree = [], stat = [] } = request ?? {};
  if (![read, list, tree, stat].every((paths) => Array.isArray(paths)))
    throw Error("Invalid source request");
  if (read.length + list.length + tree.length + stat.length > MAX_PATHS)
    throw Error("Too many source paths");
  function locate(path: unknown) {
    if (typeof path !== "string" || path.includes("\0") || path.includes("\\")) return;
    const parts = path ? path.split("/") : [];
    if (parts.some((part) => !part || part === "." || part === ".." || hidden(part))) return;
    try {
      const target = realpathSync(join(root, ...parts));
      const rel = relative(root, target);
      if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) return;
      // A link inside the root may still lead into .git.
      if (rel.split(sep).some(hidden)) return;
      return { target, stat: statSync(target) };
    } catch {
      return;
    }
  }
  const reply: SourceReply = { files: {}, folders: {}, stamps: {} };
  function folder(path: string): SourceFolder | null {
    const found = locate(path);
    if (!found?.stat.isDirectory()) return null;
    const files: string[] = [];
    const folders: string[] = [];
    try {
      for (const entry of readdirSync(found.target, { withFileTypes: true })) {
        // A link is a file or a folder by what it points at.
        const kind = entry.isSymbolicLink()
          ? locate(path ? path + "/" + entry.name : entry.name)?.stat
          : entry;
        if (kind?.isDirectory()) folders.push(entry.name);
        else if (kind?.isFile()) files.push(entry.name);
      }
    } catch {
      return null;
    }
    return { files, folders, stamp: stampOf(found.stat) };
  }
  for (const path of list) reply.folders[path] = folder(path);
  let listed = 0;
  for (const start of tree) {
    const queue = [start];
    for (let i = 0; i < queue.length && listed < MAX_TREE; i++) {
      const path = queue[i];
      const entry = (reply.folders[path] = folder(path));
      if (!entry) continue;
      listed += 1 + entry.files.length;
      for (const name of entry.folders)
        if (name !== "node_modules" && name !== ".git") queue.push(path ? path + "/" + name : name);
    }
  }
  let size = 0;
  for (const path of read) {
    if (size > MAX_REPLY) break;
    const found = locate(path);
    reply.files[path] = null;
    if (!found?.stat.isFile() || found.stat.size > MAX_FILE) continue;
    try {
      const bytes = readFileSync(found.target);
      if (bytes.includes(0)) continue;
      const text = decoder.decode(bytes);
      size += text.length;
      reply.files[path] = { text, stamp: stampOf(found.stat) };
    } catch {
      continue;
    }
  }
  for (const path of stat) {
    const found = locate(path);
    reply.stamps[path] = found ? stampOf(found.stat) : null;
  }
  return reply;
}
