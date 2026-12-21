import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { applyGitAction, gitDiff, gitStatus } from "./git";
import type { GitAction, GitScope } from "../protocol";

const MAX_BYTES = 1024 * 1024;
const MAX_MATCHES = 200;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const versionOf = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

function validName(name: string) {
  if (!name || name === "." || name === ".." || /[\\:\0]/.test(name) || /^\.git$/i.test(name))
    return false;
  return (
    process.platform !== "win32" ||
    !/([. ]$|^(?:git~1|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$))/i.test(name)
  );
}

function decode(bytes: Uint8Array) {
  if (bytes.length > MAX_BYTES) throw new Error("File too large (1 MiB maximum)");
  if (bytes.includes(0)) throw new Error("Binary file");
  try {
    return decoder.decode(bytes);
  } catch {
    throw new Error("Binary file or invalid UTF-8");
  }
}

export class Workspace {
  private readonly root: string;

  constructor(absoluteDir: string) {
    if (!isAbsolute(absoluteDir)) throw new Error("Workspace root must be absolute");
    this.root = realpathSync(absoluteDir);
    if (!lstatSync(this.root).isDirectory()) throw new Error("Invalid workspace directory");
  }

  // Inspect each component, including dangling links and Windows junctions.
  private target(path: string, kind: "file" | "directory" | "create" = "file") {
    if (!lstatSync(this.root).isDirectory()) throw new Error("Workspace root changed");
    if (kind === "directory" && path === "") return this.root;
    const parts = path.split("/");
    if (!parts.every(validName)) throw new Error("Invalid workspace path");
    let file = this.root;
    for (const [i, part] of parts.entries()) {
      file = join(file, part);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) throw new Error("Symlinks are not allowed");
      if (i < parts.length - 1 || kind === "directory") {
        if (!stat && kind === "create") mkdirSync(file);
        else if (stat && !stat.isDirectory()) throw new Error("Expected directory");
      } else if (stat) {
        if (!stat.isFile()) throw new Error("Expected regular file");
        if (stat.size > MAX_BYTES) throw new Error("File too large (1 MiB maximum)");
      }
    }
    return file;
  }

  async list(path = "") {
    const entries = await readdir(this.target(path, "directory"), { withFileTypes: true });
    return entries
      .filter((e) => validName(e.name) && (e.isDirectory() || e.isFile()))
      .map((e) => ({
        name: e.name,
        path: path ? path + "/" + e.name : e.name,
        directory: e.isDirectory(),
      }))
      .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
  }

  async read(path: string) {
    const file = this.target(path);
    const bytes = await Bun.file(file)
      .slice(0, MAX_BYTES + 1)
      .bytes();
    return { text: decode(bytes), version: versionOf(bytes) };
  }

  async save(path: string, text: string, version: string | null) {
    if (typeof text !== "string" || text.includes("\0")) throw new Error("Expected text");
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error("File too large (1 MiB maximum)");
    const bytes = Buffer.from(text);
    const file = this.target(path, version === null ? "create" : "file");
    const stat = lstatSync(file, { throwIfNoEntry: false });
    // Keep comparison and publication synchronous so concurrent editor saves serialize.
    if (version === null) {
      if (stat) throw new Error("Conflict: file already exists");
      writeFileSync(file, bytes, { flag: "wx" });
    } else {
      if (!stat?.isFile() || stat.size > MAX_BYTES) throw new Error("Conflict: file missing or changed");
      const temp = join(dirname(file), "." + crypto.randomUUID() + ".tmp");
      writeFileSync(temp, bytes, { flag: "wx", mode: stat.mode });
      try {
        const current = readFileSync(this.target(path));
        if (versionOf(current) !== version) throw new Error("Conflict: file changed on disk");
        decode(current);
        renameSync(temp, file);
      } catch (error) {
        unlinkSync(temp);
        throw error;
      }
    }
    return { version: versionOf(bytes) };
  }

  async search(query: string) {
    const hits: { path: string; line: number; text: string }[] = [];
    if (!query) return hits;
    const needle = query.toLowerCase();
    const visit = async (dir: string) => {
      for (const entry of await this.list(dir)) {
        if (entry.directory) {
          if (
            !["node_modules", ".hutch", "build", "dist", "out", ".next", "coverage", "target"].includes(
              entry.name,
            )
          )
            await visit(entry.path).catch(() => {});
        } else {
          const file = await this.read(entry.path).catch(() => null);
          if (!file) continue;
          for (const [i, text] of file.text.split(/\r?\n/).entries()) {
            if (text.toLowerCase().includes(needle)) hits.push({ path: entry.path, line: i + 1, text });
            if (hits.length >= MAX_MATCHES) return;
          }
        }
        if (hits.length >= MAX_MATCHES) return;
      }
    };
    await visit("");
    return hits;
  }

  async git() {
    return gitStatus(this.target("", "directory"), (path) => this.target(path));
  }

  private changingGit = false;
  async gitAction(action: GitAction) {
    if (this.changingGit) throw Error("A Git action is already running.");
    this.changingGit = true;
    try {
      return await applyGitAction(this.target("", "directory"), action, (path) => this.target(path));
    } finally {
      this.changingGit = false;
    }
  }

  async diff(path: string, scope?: GitScope, from?: string | null) {
    const file = this.target(path);
    if (scope === "staged") {
      if (from != null) this.target(from);
      return gitDiff(this.root, path, scope, from ?? undefined);
    }
    if (scope !== undefined && scope !== "unstaged") throw Error("Invalid Git scope");
    if (lstatSync(file, { throwIfNoEntry: false })) await this.read(path);
    return gitDiff(this.root, path, scope);
  }
}
