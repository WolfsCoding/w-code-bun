import type { Database } from "bun:sqlite";
import type { StepRun } from "@w-code/tasks";

type Saved = Omit<StepRun, "question">;

type Row = { [Key in keyof Saved]-?: Saved[Key] | null } & Pick<
  Saved,
  "step" | "started" | "outcome" | "attempt"
>;

/** The steps that runs of workflows have started, with what each one answered. */
export function taskSteps(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduledSteps(
      run INTEGER NOT NULL, step INTEGER NOT NULL, started INTEGER NOT NULL, outcome TEXT NOT NULL,
      reason TEXT, thread TEXT NOT NULL, result TEXT, PRIMARY KEY(run,step));
  `);
  if (!db.query("SELECT 1 FROM pragma_table_info('scheduledSteps') WHERE name='attempt'").get())
    db.exec(`
      ALTER TABLE scheduledSteps ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE scheduledSteps ADD COLUMN again INTEGER;
    `);
  const add = db.query(
    `INSERT INTO scheduledSteps(run,step,started,outcome,thread) VALUES(?1,?2,?3,'running',?4)
      ON CONFLICT(run,step) DO UPDATE SET
      started=?3,outcome='running',reason=NULL,thread=?4,attempt=attempt+1,again=NULL`,
  );
  // Its result is the question until the user has answered it. No thread belongs to it.
  const ask = db.query(
    "INSERT INTO scheduledSteps(run,step,started,outcome,thread,result) VALUES(?,?,?,'asking','',?)",
  );
  const answer = db.query(
    "UPDATE scheduledSteps SET outcome='completed',result=?3 WHERE run=?1 AND step=?2 AND outcome='asking'",
  );
  const withdraw = db.query(
    "UPDATE scheduledSteps SET outcome='stopped',result=NULL WHERE run=? AND outcome='asking'",
  );
  const end = db.query(
    `UPDATE scheduledSteps SET outcome=?3,reason=?4,result=?5,again=?6
      WHERE run=?1 AND step=?2 AND outcome='running'`,
  );
  const of = db.query<Row, [number]>(
    `SELECT step,started,outcome,reason,thread,attempt,again FROM scheduledSteps
      WHERE run=? ORDER BY step`,
  );
  const result = db.query<{ result: string | null }, [number, number]>(
    "SELECT result FROM scheduledSteps WHERE run=? AND step=?",
  );
  const reset = db.query("DELETE FROM scheduledSteps WHERE run=? AND outcome<>'completed'");
  const prune = db.query("DELETE FROM scheduledSteps WHERE run NOT IN (SELECT id FROM scheduledRuns)");
  return {
    /** Notes a step as running, for the first time or once more. */
    start: (run: number, step: number, started: number, thread: string) =>
      add.run(run, step, started, thread),
    ask: (run: number, step: number, started: number, question: string) =>
      ask.run(run, step, started, question),
    /** Whether the step was waiting for this answer. */
    answer: (run: number, step: number, text: string) => !!answer.run(run, step, text).changes,
    /** Takes back the questions of a run that ended without their answers. */
    withdraw: (run: number) => withdraw.run(run),
    /** Ends a running step. `again` is when it is tried once more. */
    end: (
      run: number,
      step: number,
      outcome: StepRun["outcome"],
      reason: string | null,
      text = "",
      again: number | null = null,
    ) => end.run(run, step, outcome, reason, text, again),
    of: (run: number): Saved[] =>
      of.all(run).map(({ reason, again, thread, ...step }) => ({
        ...step,
        ...(thread && { thread }),
        ...(reason && { reason }),
        ...(again !== null && { again }),
      })),
    result: (run: number, step: number) => result.get(run, step)?.result ?? "",
    /** Lets the steps that did not complete start as if they never had. */
    reset: (run: number) => reset.run(run),
    /** Forgets the steps of runs that are gone. */
    prune: () => prune.run(),
  };
}
