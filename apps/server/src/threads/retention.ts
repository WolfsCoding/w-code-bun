import type { Database } from "bun:sqlite";
import type { Message, Thread } from "@w-code/contracts";
import { sentMessage } from "@w-code/contracts/sent";
import type { ToolStep } from "@w-code/agents";
import { stepStore } from "./threadRows";

const day = 86400000;
const long = 1024;
type Mode = "remove" | "shorten" | "keep";

function retain(step: ToolStep, mode: Mode): ToolStep | undefined {
  // Questions, user replies and send_to_user are part of the transcript.
  if (step.asked || sentMessage(step)) return step;
  if (mode === "remove") return;
  const next = { ...step };
  if ((step.detail?.length ?? 0) > long) delete next.detail;
  if ((step.output?.length ?? 0) > long || step.more) {
    delete next.output;
    delete next.more;
  }
  return next;
}

/** Run before any workbench loads its rows. A fork can still need its parent's tool calls. */
export function pruneOldTools(db: Database, now = Date.now()) {
  const size = db
    .query<{ bytes: number }, []>(
      "SELECT (page_count-freelist_count)*page_size AS bytes FROM pragma_page_count,pragma_freelist_count,pragma_page_size",
    )
    .get()!;
  if (size.bytes <= 1024 ** 3) return;
  pruneToolRows(db, now);
}

export function pruneToolRows(db: Database, now: number) {
  const steps = stepStore(db);
  const modes = new Map<string, Mode>();
  const rows = db.query<{ project: string; id: string; data: string }, []>(
    "SELECT project,id,data FROM threads",
  );
  const journal = !!db.query("SELECT 1 FROM sqlite_master WHERE name='turns'").get();
  const active = new Set(
    journal
      ? db
          .query<{ thread: string }, []>(
            "SELECT DISTINCT thread FROM turns WHERE pending=1 OR status='running'",
          )
          .all()
          .map((row) => row.thread)
      : [],
  );
  const save = db.query("UPDATE threads SET data=? WHERE project=? AND id=?");
  const remove = db.query("DELETE FROM turnSteps WHERE turn=?");
  const write = db.query("UPDATE turnSteps SET steps=? WHERE turn=?");

  function modeOf(thread: Thread, message: Message, compacted: boolean): Mode {
    if (active.has(thread.id) || !message.finishedAt || message.finishedAt > now - 2 * day)
      return "keep";
    if (thread.updated < now - (thread.agent === "delegate" ? 2 : 30) * day) return "remove";
    return compacted ? "shorten" : "keep";
  }

  // Resolve shared turns first. A custom frontend has a separate, JSON-encoded namespace.
  for (const row of rows.iterate()) {
    const thread: Thread = JSON.parse(row.data);
    let compacted = false;
    for (let i = thread.messages.length - 1; i >= 0; i--) {
      const message = thread.messages[i]!;
      const id = message.turnId;
      if (!id || (!message.stepCount && !message.steps?.length)) continue;
      const mode = row.project.startsWith("[") ? "keep" : modeOf(thread, message, compacted);
      const old = modes.get(id);
      if (!old || mode === "keep" || (mode === "shorten" && old === "remove")) modes.set(id, mode);
      if (!compacted && mode === "keep" && message.finishedAt && message.finishedAt <= now - 2 * day)
        compacted = !!(message.steps ?? steps.read(id))?.some(
          (step) => step.name === "Compact context" && step.status === "completed",
        );
    }
  }
  db.transaction(() => {
    if (journal) db.run("CREATE INDEX IF NOT EXISTS turnsById ON turns(id)");
    const counts = new Map<string, number>();
    for (const [id, mode] of modes) {
      if (mode === "keep") continue;
      const before = steps.read(id);
      if (before) {
        const after = before.flatMap((step) => retain(step, mode) ?? []);
        if (after.length) write.run(Bun.zstdCompressSync(JSON.stringify(after)), id);
        else remove.run(id);
        counts.set(id, after.length);
      }
      if (!journal) continue;
      const owner = db
        .query<{ scope: string; thread: string }, [string]>(
          "SELECT scope,thread FROM turns WHERE id=? AND pending=0 AND status!='running'",
        )
        .get(id);
      if (!owner) continue;
      const key = [owner.scope, owner.thread, id];
      db.run(
        "DELETE FROM commandOutputs WHERE scope=? AND thread=? AND id=?" +
          (mode === "shorten" ? " AND length(output)>1024" : ""),
        key,
      );
      const events = db.query<{ sequence: number; payload: string }, string[]>(
        "SELECT sequence,payload FROM turnEvents WHERE scope=? AND thread=? AND id=? AND json_extract(payload,'$.type')='tool'",
      );
      for (const { sequence, payload } of events.all(...key)) {
        const event = JSON.parse(payload);
        const value = retain(event.value, mode);
        if (!value) db.run("DELETE FROM turnEvents WHERE sequence=?", [sequence]);
        else if (mode === "shorten")
          db.run("UPDATE turnEvents SET payload=? WHERE sequence=?", [
            JSON.stringify({ ...event, value }),
            sequence,
          ]);
      }
    }
    for (const row of rows.iterate()) {
      if (row.project.startsWith("[")) continue;
      const thread: Thread = JSON.parse(row.data);
      let changed = false;
      for (const message of thread.messages) {
        const id = message.turnId;
        if (!id) continue;
        const mode = modes.get(id);
        if (!mode || mode === "keep") continue;
        if (message.steps) {
          message.steps = message.steps.flatMap((step) => retain(step, mode) ?? []);
          changed = true;
        }
        if (message.stepCount && counts.has(id) && message.stepCount !== counts.get(id)) {
          message.stepCount = counts.get(id);
          if (!message.stepCount) delete message.stepCount;
          changed = true;
        }
      }
      if (changed) save.run(JSON.stringify(thread), row.project, row.id);
    }
  })();
}
