import type { Database } from "bun:sqlite";
import type { Provider, Thread, TokenUsage, UsageRecord } from "../protocol";

type Turn = Pick<UsageRecord, "thread" | "turn" | "provider" | "model" | "time">;
type Text = Omit<Turn, "turn"> & { kind: NonNullable<UsageRecord["kind"]> };

// A custom frontend journals under [root, frontend], the workbench under the root itself.
function frontendOf(scope: string) {
  if (!scope.startsWith("[")) return "";
  try {
    const parsed: unknown = JSON.parse(scope);
    if (Array.isArray(parsed) && typeof parsed[1] === "string") return parsed[1];
  } catch {}
}

const parts = ["input", "output", "cachedInput", "cacheWrite", "reasoning"] as const;
// `codex exec resume` reports what the whole session has used so far, not what the turn used.
// A lower total means that Codex started counting again.
function since(last: TokenUsage | undefined, total: TokenUsage): TokenUsage {
  if (!last || parts.some((part) => (total[part] ?? 0) < (last[part] ?? 0))) return total;
  const spent = { ...total };
  for (const part of parts) if (total[part] !== undefined) spent[part] = total[part] - (last[part] ?? 0);
  // Builds before the ledger kept a session's input and output without their parts.
  if (spent.cachedInput) spent.cachedInput = Math.min(spent.cachedInput, spent.input);
  if (spent.reasoning) spent.reasoning = Math.min(spent.reasoning, spent.output);
  return spent;
}

/**
 * One row per turn that reported usage. Rows stay when a turn is rewound or its thread is
 * deleted: the tokens were spent. A custom frontend only reads its own.
 */
export function usageLedger(db: Database, frontend = "") {
  const has = (table: string) => db.query("SELECT 1 FROM sqlite_master WHERE name=?").get(table);
  function write(owner: string, turn: Turn, usage: TokenUsage) {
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
  const lastTotal = (session: string) =>
    db
      .query<{ total: string }, [string]>("SELECT total FROM codexSessions WHERE session=?")
      .get(session);
  /**
   * What a turn used, from the total its Codex session reports. A session forked from `source`
   * starts at the total of that one.
   */
  function spent(session: string, total: TokenUsage, source = session) {
    const last = lastTotal(session) ?? lastTotal(source);
    return since(last ? JSON.parse(last.total) : undefined, total);
  }
  const saveTotal = (session: string, total: TokenUsage) =>
    db.run("INSERT OR REPLACE INTO codexSessions VALUES(?,?)", [session, JSON.stringify(total)]);

  /**
   * Profiles from before the ledger kept each turn's usage as an event in its journal, which
   * never recorded the model. Until sessions were followed, a Codex turn's event, row and saved
   * message all held the total of its session.
   */
  function readJournal() {
    const events = db
      .query<
        {
          sequence: number;
          scope: string;
          thread: string;
          id: string;
          provider: Provider;
          session: string | null;
          time: number;
          payload: string;
        },
        []
      >(
        `SELECT e.sequence,t.scope,t.thread,t.id,t.provider,t.session,e.time,e.payload
          FROM turnEvents e JOIN turns t USING(scope,thread,id)
          WHERE e.payload LIKE '{"type":"usage"%' ORDER BY e.sequence`,
      )
      .all();
    const known = db.query<{ model: string; time: number }, [string, string, string]>(
      "SELECT model,time FROM turnUsage WHERE frontend=? AND thread=? AND turn=?",
    );
    const corrected = new Map<string, TokenUsage>();
    for (const { sequence, scope, thread, id, provider, session, time, payload } of events) {
      let usage: TokenUsage = JSON.parse(payload).value;
      if (typeof usage?.input !== "number" || typeof usage.output !== "number") continue;
      if (provider === "codex" && session) {
        const total = usage;
        usage = spent(session, total);
        saveTotal(session, total);
        if (usage !== total) {
          corrected.set(id, usage);
          db.run("UPDATE turnEvents SET payload=? WHERE sequence=?", [
            JSON.stringify({ type: "usage", value: usage }),
            sequence,
          ]);
        }
      }
      const owner = frontendOf(scope);
      if (owner === undefined) continue;
      const row = known.get(owner, thread, id) ?? { model: "", time };
      write(owner, { thread, turn: id, provider, ...row }, usage);
    }
    if (!corrected.size || !has("projects")) return;
    for (const { root, data } of db
      .query<{ root: string; data: string }, []>("SELECT root,data FROM projects")
      .all()) {
      const saved: { threads?: Thread[] } = JSON.parse(data);
      // A fork holds copies of its parent's messages, with the same turn ids.
      const wrong = (saved.threads ?? [])
        .flatMap((thread) => thread.messages)
        .filter((message) => message.usage && corrected.has(message.turnId ?? ""));
      for (const message of wrong) message.usage = corrected.get(message.turnId!);
      if (wrong.length) db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(saved), root]);
    }
  }
  // The last table marks the journal as read, so all of this is saved together or not at all.
  db.transaction(() => {
    db.run(`CREATE TABLE IF NOT EXISTS turnUsage(
      frontend TEXT NOT NULL, thread TEXT NOT NULL, turn TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, time INTEGER NOT NULL,
      input INTEGER NOT NULL, output INTEGER NOT NULL, cachedInput INTEGER NOT NULL,
      cacheWrite INTEGER NOT NULL, reasoning INTEGER NOT NULL,
      PRIMARY KEY(frontend,thread,turn))`);
    db.run(`CREATE TABLE IF NOT EXISTS textUsage(
      id TEXT PRIMARY KEY, frontend TEXT NOT NULL, kind TEXT NOT NULL, thread TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, time INTEGER NOT NULL,
      input INTEGER NOT NULL, output INTEGER NOT NULL, cachedInput INTEGER NOT NULL,
      cacheWrite INTEGER NOT NULL, reasoning INTEGER NOT NULL)`);
    if (has("codexSessions")) return;
    db.run("CREATE TABLE codexSessions(session TEXT PRIMARY KEY, total TEXT NOT NULL)");
    if (has("turnEvents")) readJournal();
  })();
  const rows = db.query<UsageRecord, [string]>(
    `SELECT thread,turn,provider,model,time,input,output,cachedInput,cacheWrite,reasoning
      FROM turnUsage WHERE frontend=? ORDER BY time,rowid`,
  );
  const texts = db.query<UsageRecord, [string]>(
    `SELECT kind,thread,id AS turn,provider,model,time,input,output,cachedInput,cacheWrite,reasoning
      FROM textUsage WHERE frontend=? ORDER BY time,rowid`,
  );
  return {
    spent,
    /** What a Codex session had used before W Code continued it. */
    start(session: string, total: TokenUsage) {
      db.run("INSERT OR IGNORE INTO codexSessions VALUES(?,?)", [session, JSON.stringify(total)]);
    },
    /** A Codex turn passes its session and the total the session reported. */
    record: db.transaction(
      (turn: Turn, usage: TokenUsage, codex?: { session: string; total: TokenUsage }) => {
        write(frontend, turn, usage);
        if (codex) saveTotal(codex.session, codex.total);
      },
    ),
    /** A one-shot call that wrote a title or a commit message. */
    recordText({ kind, thread, provider, model, time }: Text, usage: TokenUsage) {
      db.query("INSERT INTO textUsage VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").run(
        crypto.randomUUID(),
        frontend,
        kind,
        thread,
        provider,
        model,
        time,
        usage.input,
        usage.output,
        usage.cachedInput ?? 0,
        usage.cacheWrite ?? 0,
        usage.reasoning ?? 0,
      );
    },
    list: () => [...rows.all(frontend), ...texts.all(frontend)],
  };
}
