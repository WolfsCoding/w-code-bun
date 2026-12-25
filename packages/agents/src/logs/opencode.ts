import type { Database } from "bun:sqlite";
import type { DatabaseReader } from "../sessionLogs";
import { count, record, splitUsage, text } from "./values";

type Row = { session: string; created: number | null; updated: number | null; data: string | null };

const columnsOf = (db: Database, table: string) =>
  new Set(
    db
      .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
      .all()
      .map(({ name }) => name),
  );

/**
 * Follows readOpenCodeUsage in T3 Code's provider-opencode usage.ts. OpenCode 1 keeps messages in
 * `message` and OpenCode 2 in `session_message`, with the counts in a JSON column. SQLite picks
 * them out, as the rest of a message can be large.
 */
export const opencode: DatabaseReader = {
  files: "opencode{,-*}.db",
  *read(db, _, state) {
    const since = state.at ?? 0;
    let known = false;
    for (const [table, sessions] of [
      ["message", "session"],
      ["session_message", "session_v2"],
    ]) {
      const columns = columnsOf(db, table);
      if (!columns.size) continue;
      known = true;
      const created = columns.has("time_created") ? "time_created" : "NULL";
      const updated = columns.has("time_updated") ? "time_updated" : "NULL";
      const folders = new Map(
        columnsOf(db, sessions).has("directory")
          ? db
              .query<{ id: string; directory: string }, []>(`SELECT id,directory FROM ${sessions}`)
              .all()
              .map(({ id, directory }) => [id, directory])
          : [],
      );
      const where = [
        // A compaction's own request is on its message.
        ...(columns.has("type") ? ["type IN ('assistant','compaction')"] : []),
        ...(updated === "NULL" ? [] : [`time_updated>=${since}`]),
      ];
      const rows = db.query<Row, []>(
        `SELECT session_id AS session,${created} AS created,${updated} AS updated,
          CASE WHEN json_valid(data) THEN json_object('role',data->'$.role','tokens',data->'$.tokens',
            'model',data->'$.model','modelID',data->'$.modelID','time',data->'$.time') END AS data
          FROM ${table} ${where.length ? "WHERE " + where.join(" AND ") : ""}`,
      );
      for (const row of rows.iterate()) {
        state.at = Math.max(state.at ?? 0, row.updated ?? 0);
        yield;
        if (!row.data) continue;
        const message = record(JSON.parse(row.data));
        if (message.role != null && message.role !== "assistant") continue;
        const named = record(message.model);
        const model = text(named.id) || text(named.modelID) || text(message.modelID);
        const time = count(record(message.time).created) || (row.created ?? 0);
        const tokens = record(message.tokens);
        const cache = record(tokens.cache);
        const reasoning = count(tokens.reasoning);
        const usage = splitUsage({
          fresh: count(tokens.input),
          cachedInput: count(cache.read),
          cacheWrite: count(cache.write),
          output: count(tokens.output) + reasoning,
          reasoning,
        });
        if (!usage || !model || !time) continue;
        yield {
          // A fork copies messages under new IDs and keeps their times.
          key: ["opencode", time, model].join(":"),
          session: row.session,
          folder: folders.get(row.session) ?? "",
          model,
          time,
          usage,
        };
      }
    }
    if (!known) throw Error("No messages in this database");
  },
};
