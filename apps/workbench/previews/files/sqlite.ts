import type { Source } from "./source";

// Reads tables straight from the file format, https://sqlite.org/fileformat2.html. No SQL runs,
// so nothing that a file defines can run either.

const maxText = 1000;
/** The part of a row that is read. Longer values are cut. */
const maxPayload = 256 * 1024;

export type SqliteTable = { name: string; columns: string[]; rows: (limit: number) => Promise<Rows> };
type Rows = { rows: string[][]; more: boolean };
type Value = string | number | bigint | null;

const quotes: Record<string, string> = { '"': '"', "'": "'", "`": "`", "[": "]" };
/** Splits the inside of the first parentheses at its commas. */
function definitions(sql: string) {
  const parts: string[] = [];
  let depth = 0;
  let part = "";
  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    const comment = sql.startsWith("--", i) ? "\n" : sql.startsWith("/*", i) ? "*/" : "";
    if (comment) {
      const end = sql.indexOf(comment, i + 2);
      i = end < 0 ? sql.length : end + comment.length - 1;
      part += " ";
      continue;
    }
    if (quotes[char]) {
      const end = sql.indexOf(quotes[char], i + 1);
      const quoted = sql.slice(i, end < 0 ? sql.length : end + 1);
      if (depth) part += quoted;
      i += quoted.length - 1;
      continue;
    }
    if (char === ")" && --depth === 0) break;
    if (char === "," && depth === 1) {
      parts.push(part.trim());
      part = "";
    } else if (depth) part += char;
    if (char === "(") depth++;
  }
  return [...parts, part.trim()];
}
type Column = { name: string; key: boolean; stored: boolean };
export function columnsOf(sql: string): Column[] {
  const parts = definitions(sql);
  const constraint = /^(?:constraint|primary|unique|check|foreign)\b/i;
  const keys = parts.flatMap(
    (part) =>
      /^(?:constraint\s+\S+\s+)?primary\s+key\s*\(\s*["'`[]?([^"'`\],)]+)["'`\]]?\s*\)/i.exec(
        part,
      )?.[1] ?? [],
  );
  return parts
    .filter((part) => part && !constraint.test(part))
    .map((part) => {
      const [all, double, single, back, square, bare] =
        /^(?:"([^"]*)"|'([^']*)'|`([^`]*)`|\[([^\]]*)\]|([^\s(]+))/.exec(part) ?? [part];
      const name = double ?? single ?? back ?? square ?? bare ?? part;
      const rest = part.slice(all.length);
      const integer = /^\s*integer\b/i.test(rest);
      return {
        name,
        // Such a column is the number of the row, which is kept outside of the row.
        key: integer && (/\bprimary\s+key\b(?!\s+desc)/i.test(rest) || keys.includes(name)),
        stored: !/\bas\s*\(/i.test(rest) || /\bstored\b/i.test(rest),
      };
    });
}

export async function openSqlite(source: Source) {
  const damaged = () => Error("This file is damaged or not an SQLite database.");
  const head = await source.read(0, 100);
  if (head.length < 100 || new TextDecoder().decode(head.subarray(0, 15)) !== "SQLite format 3")
    throw damaged();
  const info = new DataView(head.buffer, head.byteOffset, 100);
  const pageSize = info.getUint16(16) === 1 ? 65536 : info.getUint16(16);
  const usable = pageSize - head[20];
  if (pageSize < 512 || usable < 480) throw damaged();
  const decoder = new TextDecoder(
    ["utf-8", "utf-8", "utf-16le", "utf-16be"][info.getUint32(56)] ?? "utf-8",
  );
  const page = async (number: number) => {
    const bytes = await source.read((number - 1) * pageSize, number * pageSize);
    if (number < 1 || bytes.length < pageSize) throw damaged();
    return bytes;
  };
  function varint(bytes: Uint8Array, at: number): [value: number, next: number] {
    let value = 0n;
    for (let i = 0; i < 9; i++) {
      const byte = bytes[at + i];
      if (byte === undefined) throw damaged();
      if (i === 8) return [Number(BigInt.asIntN(64, (value << 8n) | BigInt(byte))), at + 9];
      value = (value << 7n) | BigInt(byte & 0x7f);
      if (byte < 0x80) return [Number(BigInt.asIntN(64, value)), at + i + 1];
    }
    throw damaged();
  }
  function values(payload: Uint8Array): Value[] {
    const data = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const [headerSize, first] = varint(payload, 0);
    const found: Value[] = [];
    let body = headerSize;
    for (let at = first; at < headerSize;) {
      let type;
      [type, at] = varint(payload, at);
      const size =
        type >= 12 ? Math.floor((type - 12) / 2) : ([0, 1, 2, 3, 4, 6, 8, 8, 0, 0][type] ?? 0);
      if (type === 0) found.push(null);
      else if (type === 8 || type === 9) found.push(type - 8);
      else if (type >= 12 && type % 2 === 0)
        found.push(`[blob: ${size} ${size === 1 ? "byte" : "bytes"}]`);
      else if (type >= 13) {
        const shown = payload.subarray(body, body + Math.min(size, maxText * 4));
        const text = decoder.decode(shown);
        found.push(text.length > maxText || shown.length < size ? text.slice(0, maxText) + "…" : text);
      } else if (body + size > payload.length) found.push("…");
      else if (type === 7) found.push(data.getFloat64(body));
      else if (type === 6) found.push(data.getBigInt64(body));
      else {
        let number = data.getInt8(body);
        for (let i = 1; i < size; i++) number = number * 256 + payload[body + i];
        found.push(number);
      }
      body += size;
    }
    return found;
  }
  async function payloadOf(bytes: Uint8Array, at: number, size: number) {
    const most = usable - 35;
    let here = size;
    if (size > most) {
      const least = Math.floor(((usable - 12) * 32) / 255) - 23;
      const fit = least + ((size - least) % (usable - 4));
      here = fit <= most ? fit : least;
    }
    if (here === size) return bytes.subarray(at, at + size);
    const whole = new Uint8Array(Math.min(size, maxPayload));
    whole.set(bytes.subarray(at, at + Math.min(here, whole.length)));
    let next = new DataView(bytes.buffer, bytes.byteOffset).getUint32(at + here);
    for (let filled = here; filled < whole.length && next; filled += usable - 4) {
      const more = await page(next);
      whole.set(more.subarray(4, Math.min(usable, 4 + whole.length - filled)), filled);
      next = new DataView(more.buffer, more.byteOffset).getUint32(0);
    }
    return whole;
  }
  async function* rows(root: number): AsyncGenerator<{ id: number; values: Value[] }> {
    const seen = new Set<number>();
    const queue = [root];
    while (queue.length) {
      const number = queue.pop()!;
      // A damaged file can lead in circles.
      if (seen.has(number)) throw damaged();
      seen.add(number);
      const bytes = await page(number);
      const data = new DataView(bytes.buffer, bytes.byteOffset, pageSize);
      const start = number === 1 ? 100 : 0;
      const kind = bytes[start];
      const cells = data.getUint16(start + 3);
      if ((kind !== 5 && kind !== 13) || start + 12 + cells * 2 > pageSize) throw damaged();
      const pointers = start + (kind === 5 ? 12 : 8);
      const cell = (i: number) => data.getUint16(pointers + i * 2);
      if (kind === 5) {
        queue.push(data.getUint32(start + 8));
        for (let i = cells - 1; i >= 0; i--) {
          if (cell(i) + 4 > pageSize) throw damaged();
          queue.push(data.getUint32(cell(i)));
        }
        continue;
      }
      for (let i = 0; i < cells; i++) {
        const [size, next] = varint(bytes, cell(i));
        const [id, body] = varint(bytes, next);
        yield { id, values: values(await payloadOf(bytes, body, size)) };
      }
    }
  }
  const tables: SqliteTable[] = [];
  for await (const { values } of rows(1)) {
    const [type, name, , root, sql] = values.map((value) => (value === null ? "" : String(value)));
    if (type !== "table" || name.startsWith("sqlite_") || !Number(root)) continue;
    const all = columnsOf(sql);
    const columns = all.filter((column) => column.stored);
    tables.push({
      name,
      columns: columns.map((column) => column.name),
      async rows(limit) {
        if (/\bwithout\s+rowid\b[^()]*$/i.test(sql))
          throw Error("Tables without row IDs are not shown.");
        const found: string[][] = [];
        for await (const { id, values } of rows(Number(root))) {
          if (found.length === limit) return { rows: found, more: true };
          found.push(
            columns.map((column, i) => {
              const value = values[i] ?? null;
              return value === null ? (column.key ? String(id) : "NULL") : String(value);
            }),
          );
        }
        return { rows: found, more: false };
      },
    });
  }
  // A running app keeps its newest changes in a second file for a while.
  return { tables, pending: head[18] === 2 };
}
