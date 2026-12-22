import type { Database } from "bun:sqlite";
import type { Provider, TokenUsage, UsageRecord } from "../protocol";

type Turn = Pick<UsageRecord, "thread" | "turn" | "provider" | "model" | "time">;

// A custom frontend journals under [root, frontend], the workbench under the root itself.
function frontendOf(scope: string) {
  if (!scope.startsWith("[")) return "";
  try {
    const parsed: unknown = JSON.parse(scope);
    if (Array.isArray(parsed) && typeof parsed[1] === "string") return parsed[1];
  } catch {}
}

/**
 * One row per turn that reported usage. Rows stay when a turn is rewound or its thread is
 * deleted: the tokens were spent. A custom frontend only reads its own.
 */
export function usageLedger(db: Database, frontend = "") {
  function record(owner: string, turn: Turn, usage: TokenUsage) {
    db.query("INSERT OR REPLACE INTO turnUsage VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(
      owner,
      turn.thread,
      turn.turn,
      turn.provider,
      turn.model,
      turn.time,
      usage.input,
      usage.output,
      usage.cachedInput ?? 0,
      usage.cacheWrite ?? 0,
      usage.reasoning ?? 0,
    );
  }
  // The table marks the copy below as done, so both are saved together or not at all.
  db.transaction(() => {
    const has = (table: string) => db.query("SELECT 1 FROM sqlite_master WHERE name=?").get(table);
    if (has("turnUsage")) return;
    db.run(`CREATE TABLE turnUsage(
      frontend TEXT NOT NULL, thread TEXT NOT NULL, turn TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, time INTEGER NOT NULL,
      input INTEGER NOT NULL, output INTEGER NOT NULL, cachedInput INTEGER NOT NULL,
      cacheWrite INTEGER NOT NULL, reasoning INTEGER NOT NULL,
      PRIMARY KEY(frontend,thread,turn))`);
    if (!has("turnEvents")) return;
    // Profiles from before the ledger kept each turn's usage as an event in its journal. The
    // journal never recorded the model.
    const events = db
      .query<
        {
          scope: string;
          thread: string;
          id: string;
          provider: Provider;
          time: number;
          payload: string;
        },
        []
      >(
        `SELECT t.scope,t.thread,t.id,t.provider,e.time,e.payload
          FROM turnEvents e JOIN turns t USING(scope,thread,id)
          WHERE e.payload LIKE '{"type":"usage"%' ORDER BY e.sequence`,
      )
      .all();
    for (const { scope, thread, id, provider, time, payload } of events) {
      const usage: TokenUsage = JSON.parse(payload).value;
      if (typeof usage?.input !== "number" || typeof usage.output !== "number") continue;
      const owner = frontendOf(scope);
      if (owner !== undefined) record(owner, { thread, turn: id, provider, model: "", time }, usage);
    }
  })();
  const rows = db.query<UsageRecord, [string]>(
    `SELECT thread,turn,provider,model,time,input,output,cachedInput,cacheWrite,reasoning
      FROM turnUsage WHERE frontend=? ORDER BY time,rowid`,
  );
  return {
    record: (turn: Turn, usage: TokenUsage) => record(frontend, turn, usage),
    list: () => rows.all(frontend),
  };
}
