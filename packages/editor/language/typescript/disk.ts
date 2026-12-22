import type { SourceReply, SourceRequest } from "../../../protocol/sourceFiles";
import type { ProjectFiles } from "../services";

// Names by their key, which is lowercase on a file system that ignores case.
type Folder = { path: string; files: Map<string, string>; folders: Map<string, string>; stamp: string };
type File = { path: string; text: string; stamp: string; version: number };
let clock = 0;

export const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const sameNames = (a: Map<string, string>, b: Map<string, string>) =>
  a.size === b.size && [...a.keys()].every((key) => b.has(key));

// The compiler asks for files one at a time and cannot wait, so this reads the workspace with
// blocking requests and remembers every answer. A probe for a file that is not there costs no
// request: its folder's listing already says so. Paths are relative to the workspace root.
export class Disk {
  /** Counts the refreshes that found text changed. */
  generation = 0;
  /** Counts the refreshes that found files added or removed. */
  structure = 0;
  private readonly folders = new Map<string, Folder | null>();
  private readonly files = new Map<string, File | null>();
  private checked = 0;
  constructor(
    private readonly root: string,
    private readonly source: ProjectFiles | undefined,
    private readonly caseSensitive: boolean,
  ) {}
  /** False when the workspace cannot be read, and only open files exist. */
  get online() {
    return !!this.folder("");
  }
  private key(path: string) {
    return this.caseSensitive ? path : path.toLowerCase();
  }
  private ask(request: SourceRequest): SourceReply | undefined {
    if (!this.source) return;
    try {
      const call = new XMLHttpRequest();
      call.open("POST", this.source.url, false);
      call.setRequestHeader("Content-Type", "application/json");
      for (const [name, value] of Object.entries(this.source.headers))
        call.setRequestHeader(name, value);
      call.send(JSON.stringify([this.root, request]));
      if (call.status === 200) return JSON.parse(call.responseText);
    } catch {
      return;
    }
  }
  private read(path: string, entry: SourceReply["folders"][string] | undefined): Folder | null {
    const names = (list: string[]) => new Map(list.map((name) => [this.key(name), name]));
    return entry
      ? { path, stamp: entry.stamp, files: names(entry.files), folders: names(entry.folders) }
      : null;
  }
  folder(path: string): Folder | null {
    const known = this.folders.get(this.key(path));
    if (known !== undefined) return known;
    const exists = path === "" || this.folder(parent(path))?.folders.has(this.key(base(path)));
    const folder = this.read(path, exists ? this.ask({ list: [path] })?.folders[path] : undefined);
    this.folders.set(this.key(path), folder);
    return folder;
  }
  /** The name of a file as the disk spells it, or undefined when there is none. */
  name(path: string) {
    return path === "" ? undefined : this.folder(parent(path))?.files.get(this.key(base(path)));
  }
  file(path: string): File | null {
    const known = this.files.get(this.key(path));
    if (known !== undefined) return known;
    this.load([path]);
    return this.files.get(this.key(path)) ?? null;
  }
  /** Reads many files in few requests. */
  load(paths: string[]) {
    const missing = (path: string) => !this.files.has(this.key(path));
    for (const path of paths.filter(missing))
      if (this.name(path) === undefined) this.files.set(this.key(path), null);
    for (let wanted = paths.filter(missing); wanted.length; wanted = wanted.filter(missing)) {
      const read = Object.entries(this.ask({ read: wanted.slice(0, 2000) })?.files ?? {});
      for (const [path, file] of read)
        this.files.set(this.key(path), file && { path, ...file, version: ++clock });
      if (!read.length) for (const path of wanted) this.files.set(this.key(path), null);
    }
  }
  /** Lists a folder and the folders below it in one request. */
  walk(path: string) {
    if (!this.folder(path)) return;
    const reply = this.ask({ tree: [path] });
    for (const [name, entry] of Object.entries(reply?.folders ?? {}))
      this.folders.set(this.key(name), this.read(name, entry));
  }
  /** Forgets what changed on disk. A few requests at most, and not more often than `every` ms. */
  refresh(every: number) {
    const now = Date.now();
    if (!this.source || now - this.checked < every) return;
    this.checked = now;
    const known = [...this.folders.values(), ...this.files.values()].filter((entry) => !!entry);
    // An unreachable workspace is read from the start once it answers.
    if (!known.length) {
      if (this.folders.size) this.structure++;
      this.folders.clear();
      this.files.clear();
      return;
    }
    const stale: (Folder | File)[] = [];
    for (let at = 0; at < known.length; at += 10_000) {
      const part = known.slice(at, at + 10_000);
      const stamps = this.ask({ stat: part.map((entry) => entry.path) })?.stamps;
      stale.push(...part.filter((entry) => stamps?.[entry.path] !== entry.stamp));
    }
    if (!stale.length) return;
    // Saving a file replaces it, which touches its folder. Only a changed listing counts.
    const folders = stale.filter((entry) => "folders" in entry);
    const listed = this.ask({ list: folders.map((folder) => folder.path) })?.folders ?? {};
    let restructured = false;
    for (const old of folders) {
      const next = this.read(old.path, listed[old.path]);
      if (next && sameNames(old.files, next.files) && sameNames(old.folders, next.folders))
        old.stamp = next.stamp;
      else {
        restructured = true;
        this.folders.delete(this.key(old.path));
      }
    }
    for (const entry of stale) if ("text" in entry) this.files.delete(this.key(entry.path));
    this.generation++;
    if (!restructured) return;
    // Absence was read off listings that are gone now.
    for (const map of [this.folders, this.files])
      for (const [key, entry] of map) if (!entry) map.delete(key);
    this.structure++;
  }
}
