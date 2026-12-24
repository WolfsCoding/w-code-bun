import { bytesSource, type Source } from "./source";

const MB = 1024 * 1024;
const maxEntries = 100_000;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
function nameOf(bytes: Uint8Array) {
  try {
    return utf8.decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Unpacks at most `limit` bytes. A small file can claim to hold far more than fits in memory. */
export async function inflate(bytes: Uint8Array, format: CompressionFormat, limit: number) {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream(format));
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const reader = stream.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      void reader.cancel().catch(() => {});
      throw Error(`This file unpacks to more than ${limit / MB} MB.`);
    }
    parts.push(value as Uint8Array<ArrayBuffer>);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

export type Entry = { path: string; size: number; modified?: Date; folder: boolean };
type ZipEntry = Entry & { method: number; packed: number; at: number; locked: boolean };
export type Zip = {
  entries: ZipEntry[];
  /** The bytes of a file in the archive, or nothing when there is no such file. */
  read: (path: string, limit?: number) => Promise<Uint8Array | undefined>;
};

export async function openZip(source: Source): Promise<Zip> {
  const damaged = () => Error("This file is damaged or not a ZIP archive.");
  const tailAt = Math.max(0, source.size - 65_557);
  const tail = await source.read(tailAt, source.size);
  const end = view(tail);
  let at = tail.length - 22;
  while (at >= 0 && end.getUint32(at, true) !== 0x06054b50) at--;
  if (at < 0) throw damaged();
  let count = end.getUint16(at + 10, true);
  let size = end.getUint32(at + 12, true);
  let start = end.getUint32(at + 16, true);
  const locator = at - 20;
  if (locator >= 0 && end.getUint32(locator, true) === 0x07064b50) {
    const from = Number(end.getBigUint64(locator + 8, true));
    const record = view(await source.read(from, from + 56));
    if (record.byteLength < 56 || record.getUint32(0, true) !== 0x06064b50) throw damaged();
    count = Number(record.getBigUint64(32, true));
    size = Number(record.getBigUint64(40, true));
    start = Number(record.getBigUint64(48, true));
  }
  if (count > maxEntries || size > 64 * MB) throw Error("This archive has too many files to show.");
  const list = await source.read(start, start + size);
  const data = view(list);
  const entries: ZipEntry[] = [];
  for (let i = 0; i + 46 <= list.length && data.getUint32(i, true) === 0x02014b50;) {
    const names = i + 46;
    const extras = names + data.getUint16(i + 28, true);
    const next = extras + data.getUint16(i + 30, true) + data.getUint16(i + 32, true);
    const wide = { size: data.getUint32(i + 24, true), packed: data.getUint32(i + 20, true) };
    let local = data.getUint32(i + 42, true);
    for (let x = extras; x + 4 <= extras + data.getUint16(i + 30, true);) {
      const length = data.getUint16(x + 2, true);
      if (data.getUint16(x, true) === 1 && x + 4 + length <= list.length) {
        // Only the values that did not fit above are here, in this order.
        let field = x + 4;
        const take = (value: number) => {
          if (value !== 0xffffffff || field + 8 > x + 4 + length) return value;
          field += 8;
          return Number(data.getBigUint64(field - 8, true));
        };
        wide.size = take(wide.size);
        wide.packed = take(wide.packed);
        local = take(local);
      }
      x += 4 + length;
    }
    const time = data.getUint16(i + 12, true);
    const date = data.getUint16(i + 14, true);
    const path = nameOf(list.subarray(names, extras)).replaceAll("\\", "/");
    entries.push({
      path,
      ...wide,
      at: local,
      folder: path.endsWith("/"),
      method: data.getUint16(i + 10, true),
      locked: (data.getUint16(i + 8, true) & 1) === 1,
      modified: date
        ? new Date(
            1980 + (date >> 9),
            ((date >> 5) & 15) - 1,
            date & 31,
            time >> 11,
            (time >> 5) & 63,
            (time & 31) * 2,
          )
        : undefined,
    });
    i = next;
  }
  if (!entries.length && count) throw damaged();
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  return {
    entries,
    async read(path, limit = 50 * MB) {
      const entry = byPath.get(path);
      if (!entry) return;
      if (entry.locked) throw Error("This file is protected with a password.");
      if (entry.packed > limit) throw Error(`This file holds a part of more than ${limit / MB} MB.`);
      const head = await source.read(entry.at, entry.at + 30);
      if (head.length < 30 || view(head).getUint32(0, true) !== 0x04034b50) throw damaged();
      const from = entry.at + 30 + view(head).getUint16(26, true) + view(head).getUint16(28, true);
      const bytes = await source.read(from, from + entry.packed);
      if (entry.method === 0) return bytes;
      if (entry.method !== 8) throw Error("This file is packed in a way that cannot be read here.");
      return inflate(bytes, "deflate-raw", limit);
    },
  };
}

const text = (bytes: Uint8Array) => {
  const end = bytes.indexOf(0);
  return nameOf(end < 0 ? bytes : bytes.subarray(0, end));
};
/** Numbers are octal text, or binary with the first bit set when they are too large for that. */
function tarNumber(bytes: Uint8Array) {
  if (!(bytes[0] & 0x80)) return parseInt(text(bytes).trim() || "0", 8);
  return bytes.reduce((sum, byte, i) => sum * 256 + (i ? byte : byte & 0x7f), 0);
}
async function readTar(source: Source): Promise<Entry[]> {
  const entries: Entry[] = [];
  let named: { path?: string; size?: number; mtime?: number } = {};
  for (let at = 0; at + 512 <= source.size;) {
    const head = await source.read(at, at + 512);
    if (head.every((byte) => byte === 0)) break;
    const sum = head.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
    if (sum !== tarNumber(head.subarray(148, 156)))
      throw Error("This file is damaged or not a TAR archive.");
    if (entries.length === maxEntries) throw Error("This archive has too many files to show.");
    const type = String.fromCharCode(head[156] || 48);
    const size = named.size ?? tarNumber(head.subarray(124, 136));
    if (!(size >= 0)) throw Error("This file is damaged or not a TAR archive.");
    const body = () => source.read(at + 512, at + 512 + Math.min(size, 64 * 1024));
    if (type === "L") named.path = text(await body());
    else if (type === "x") {
      // Records of the form `<length> <key>=<value>` and a line break.
      for (const [, key, value] of nameOf(await body()).matchAll(/\d+ (path|size|mtime)=([^\n]*)\n/g))
        named = { ...named, [key]: key === "path" ? value : Number(value) };
    } else if (type !== "g" && type !== "K") {
      const prefix = text(head.subarray(257, 262)) === "ustar" ? text(head.subarray(345, 500)) : "";
      const path = named.path ?? [prefix, text(head.subarray(0, 100))].filter((part) => part).join("/");
      entries.push({
        path,
        size,
        folder: type === "5" || path.endsWith("/"),
        modified: new Date((named.mtime ?? tarNumber(head.subarray(136, 148))) * 1000),
      });
      named = {};
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

/** What an archive holds, by its content rather than its name. */
export async function listArchive(source: Source, name: string): Promise<Entry[]> {
  const start = await source.read(0, 512);
  if (start[0] === 0x1f && start[1] === 0x8b) {
    const limit = 100 * MB;
    if (source.size > limit) throw Error("Packed archives over 100 MB are not shown.");
    const inner = await inflate(await source.read(0, source.size), "gzip", limit);
    if (text(inner.subarray(257, 262)) === "ustar") return readTar(bytesSource(inner));
    return [{ path: name.replace(/\.gz$/i, ""), size: inner.length, folder: false }];
  }
  if (text(start.subarray(257, 262)) === "ustar" || /\.tar$/i.test(name)) return readTar(source);
  return (await openZip(source)).entries;
}
