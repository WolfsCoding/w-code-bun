import type { Database } from "bun:sqlite";
import { basename } from "node:path";
import type { DatabaseReader, LogUsage } from "../sessionLogs";
import { splitUsage } from "./values";

type Value = number | Uint8Array;
type Message = Map<number, Value[]>;
const none: Message = new Map();

/** The fields of a protobuf message. Fixed-width ones are skipped, as nothing here uses them. */
function decode(bytes: Uint8Array): Message {
  const message: Message = new Map();
  let at = 0;
  function varint() {
    let value = 0;
    for (let scale = 1; at < bytes.length; scale *= 128) {
      const byte = bytes[at++];
      value += (byte & 127) * scale;
      if (byte < 128) return value;
    }
    throw Error("A message ends too early");
  }
  while (at < bytes.length) {
    const tag = varint();
    const wire = tag % 8;
    let value: Value | undefined;
    if (wire === 0) value = varint();
    else {
      const length = wire === 2 ? varint() : wire === 1 ? 8 : wire === 5 ? 4 : NaN;
      if (!(at + length <= bytes.length)) throw Error("A message has an unknown shape");
      if (wire === 2) value = bytes.subarray(at, at + length);
      at += length;
    }
    if (value === undefined) continue;
    const field = Math.floor(tag / 8);
    const held = message.get(field);
    if (held) held.push(value);
    else message.set(field, [value]);
  }
  return message;
}
const bytesAt = (message: Message, field: number) => {
  const value = message.get(field)?.[0];
  return value instanceof Uint8Array ? value : undefined;
};
const numberAt = (message: Message, field: number) => {
  const value = message.get(field)?.[0];
  return typeof value === "number" && Number.isSafeInteger(value) ? value : 0;
};
const inside = (message: Message, field: number) => {
  const bytes = bytesAt(message, field);
  return bytes ? decode(bytes) : none;
};
const textAt = (message: Message, field: number) =>
  Buffer.from(bytesAt(message, field) ?? [])
    .toString()
    .trim();
const timeOf = (message: Message) =>
  numberAt(message, 1) * 1000 + Math.floor(numberAt(message, 2) / 1e6) || undefined;

/** "Claude Opus 4.6 (Thinking)" as price lists name it. An effort changes no price. */
export function modelId(name: string) {
  const id = name
    .toLowerCase()
    .replace(/\s*\(([^)]*)\)$/, "-$1")
    .replace(/\s+/g, "-");
  const claude = /^claude-(?:(\d[\d.]*)-)?(sonnet|opus|haiku)(.*)$/.exec(id);
  const named = claude
    ? ["claude", claude[2], ...(claude[1] ? [claude[1]] : [])].join("-") + claude[3]
    : id;
  return (claude ? named.replaceAll(".", "-") : named).replace(
    /-(extra-low|low|medium|high|tiered|control|thinking)$/,
    "",
  );
}
const concrete = (model: string) => /^(gemini-\d|claude-(sonnet|opus|haiku)-\d|gpt-)/.test(model);

type Entry = { index: number; model: string; number: number; time?: number; usages: Message[] };
// Where a generation and a step keep the same facts.
const places = {
  gen_metadata: { usage: 4, retries: 17, number: 3, names: [19, 21] },
  steps: { usage: 9, retries: 28, number: 1, names: [12, 8] },
} as const;
function entryOf(index: number, blob: Uint8Array, table: keyof typeof places): Entry {
  const place = places[table];
  const step = table === "steps";
  const root = decode(blob);
  const data = step ? root : inside(root, 1);
  const about = step ? inside(data, 24) : data;
  const usage = bytesAt(data, place.usage);
  const usages = usage ? [decode(usage)] : [];
  for (const retry of data.get(place.retries) ?? []) {
    const again = retry instanceof Uint8Array && bytesAt(decode(retry), 2);
    if (again) usages.push(decode(again));
  }
  const names = place.names.map((field) => modelId(textAt(about, field))).filter(Boolean);
  return {
    index,
    model: names.find(concrete) ?? names.find((name) => !/^model[_-]/.test(name)) ?? "",
    number: numberAt(about, place.number) || (usages[0] ? numberAt(usages[0], 1) : 0),
    time: step
      ? (timeOf(inside(data, 8)) ?? timeOf(inside(data, 1)))
      : timeOf(inside(inside(data, 9), 4)),
    usages,
  };
}

/**
 * Follows T3 Code's antigravityUsageReader.ts. A database is one conversation, named by its ID,
 * and holds protobuf messages. A request can be on a generation, on a step or on both.
 */
export const antigravity: DatabaseReader = {
  files: "*.db",
  *read(db: Database, { path, modified }) {
    const tables = new Set(
      db
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map(({ name }) => name),
    );
    // An index of the conversations lies next to them.
    if (!tables.has("gen_metadata") && !tables.has("steps")) return;
    const session = basename(path, ".db");
    const all: { table: keyof typeof places; entry: Entry }[] = [];
    for (const table of ["steps", "gen_metadata"] as const) {
      if (!tables.has(table)) continue;
      const column = table === "steps" ? "metadata" : "data";
      const rows = db.query<{ idx: number; data: Uint8Array | null }, []>(
        `SELECT idx,${column} AS data FROM ${table} ORDER BY idx`,
      );
      for (const { idx, data } of rows.iterate()) {
        yield;
        if (data) all.push({ table, entry: entryOf(idx, data, table) });
      }
    }
    const models = new Map<number, string>();
    const generations = new Map<number, Entry>();
    for (const { table, entry } of all) {
      if (entry.number && concrete(entry.model)) models.set(entry.number, entry.model);
      if (table === "gen_metadata") generations.set(entry.index, entry);
    }
    let began: number | undefined;
    if (tables.has("trajectory_metadata_blob"))
      for (const { data } of db
        .query<{ data: Uint8Array }, []>("SELECT data FROM trajectory_metadata_blob")
        .all())
        began ??= timeOf(inside(decode(data), 2));

    const found = new Map<string, LogUsage & { sure: boolean }>();
    // The same request can carry other IDs on its step than on its generation.
    const aliases = new Map<string, string>();
    for (const { table, entry } of all)
      for (const [part, raw] of entry.usages.entries()) {
        const output = Math.max(numberAt(raw, 3), numberAt(raw, 9) + numberAt(raw, 10));
        const usage = splitUsage({
          fresh: numberAt(raw, 2),
          cachedInput: numberAt(raw, 5),
          cacheWrite: numberAt(raw, 4),
          output,
          reasoning: numberAt(raw, 9),
        });
        if (!usage) continue;
        const time = entry.time ?? began ?? modified;
        // A retry can run on another model than the request it belongs to.
        const number = numberAt(raw, 1) || entry.number;
        const holder = [entry, table === "steps" ? generations.get(entry.index) : undefined].find(
          (item) => item?.model && (!number || item.number === number),
        );
        const model =
          holder?.model || models.get(number) || (number ? "antigravity-model-" + number : "");
        const ids = [11, 12, 7].flatMap((field) => {
          const id = textAt(raw, field);
          return id ? ["antigravity:" + field + ":" + id] : [];
        });
        const key =
          ids.map((id) => aliases.get(id)).find(Boolean) ??
          ids[0] ??
          ["antigravity", session, table, entry.index, part].join(":");
        for (const id of ids) aliases.set(id, key);
        const before = found.get(key);
        const sure = concrete(model);
        if (!before) {
          found.set(key, { key, session, folder: "", model, time, usage, sure });
          continue;
        }
        if (sure && !before.sure) Object.assign(before, { model, sure });
        before.time = Math.min(before.time, time);
        for (const name of ["input", "output", "cachedInput", "cacheWrite", "reasoning"] as const)
          before.usage[name] = Math.max(before.usage[name] ?? 0, usage[name] ?? 0);
      }
    for (const { sure: _, ...usage } of found.values()) yield usage;
  },
};
