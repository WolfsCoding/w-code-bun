import type { Database } from "bun:sqlite";
import type { StepRun } from "../../tasks";

type Row = Omit<StepRun, "reason"> & { reason: string | null };

/** The steps that runs of workflows have started, with what each one answered. */
export function taskSteps(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduledSteps(
      run INTEGER NOT NULL, step INTEGER NOT NULL, started INTEGER NOT NULL, outcome TEXT NOT NULL,
      reason TEXT, thread TEXT NOT NULL, result TEXT, PRIMARY KEY(run,step));
  `);
  const add = db.query(
    "INSERT INTO scheduledSteps(run,step,started,outcome,thread) VALUES(?,?,?,'running',?)",
  );
  const end = db.query(
    "UPDATE scheduledSteps SET outcome=?,reason=?,result=? WHERE run=? AND outcome='running'",
  );
  const of = db.query<Row, [number]>(
    "SELECT started,outcome,reason,thread FROM scheduledSteps WHERE run=? ORDER BY step",
  );
  const result = db.query<{ result: string | null }, [number, number]>(
    "SELECT result FROM scheduledSteps WHERE run=? AND step=?",
  );
  const prune = db.query("DELETE FROM scheduledSteps WHERE run NOT IN (SELECT id FROM scheduledRuns)");
  return {
    interrupt: (reason: string) =>
      db.run("UPDATE scheduledSteps SET outcome='interrupted',reason=? WHERE outcome='running'", [
        reason,
      ]),
    start: (run: number, step: number, started: number, thread: string) =>
      add.run(run, step, started, thread),
    /** Ends the step this run has going. */
    end: (run: number, outcome: StepRun["outcome"], reason: string | null, text: string) =>
      end.run(outcome, reason, text, run),
    of: (run: number): StepRun[] =>
      of.all(run).map(({ reason, ...step }) => ({ ...step, ...(reason ? { reason } : {}) })),
    result: (run: number, step: number) => result.get(run, step)?.result ?? "",
    /** Forgets the steps of runs that are gone. */
    prune: () => prune.run(),
  };
}
