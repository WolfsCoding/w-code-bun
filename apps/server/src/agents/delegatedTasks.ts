import type { Database } from "bun:sqlite";
import type { Message, Thread } from "@w-code/contracts";
import type { Outcome } from "@w-code/contracts/threadCommands";

export type { Outcome };
export type Ending = { outcome: Outcome; text: string; error?: string };
/** A task one thread handed to another. */
export type Delegate = {
  thread: string;
  parent: string;
  title: string;
  started: number;
  /** The turn that works on it, or worked on it last. */
  turn: string;
  /** Absent while it works. */
  ending?: Ending;
  /** The parent has seen the ending. */
  collected?: true;
  /** The app closed during `turn`. A further turn of the thread can still finish the task. */
  cut?: true;
};

const maxResult = 20000;
const clip = (text: string, most: number) =>
  text.length > most ? text.slice(0, most) + "\n… The rest was cut off." : text;

/** How a turn ended, from what its thread shows of it. */
export function endingOf(thread: Thread | undefined, turn: string, most = maxResult): Ending {
  const find = (role: Message["role"]) =>
    thread?.messages.find((message) => message.turnId === turn && message.role === role);
  const answer = find("assistant");
  const error = find("error");
  const text = clip(answer?.text ?? "", most);
  if (answer?.finishedAt && !error) return { outcome: "completed", text };
  const outcome = error?.stoppedByUser ? "stopped" : "failed";
  return { outcome, text, error: error?.text || "The agent stopped." };
}

/** What the agent that delegated a task reads about its end. */
export function describe({ outcome, text, error }: Ending) {
  if (outcome === "completed") return text;
  const why = outcome === "stopped" ? "It was stopped before it was done." : "It failed: " + error;
  return [why, text && "Its last message:\n" + text].filter(Boolean).join("\n\n");
}

/** The tasks threads handed to each other. They stay until one of the two threads is deleted. */
export function delegatedTasks(db: Database) {
  db.run("CREATE TABLE IF NOT EXISTS delegatedTasks(thread TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const write = db.query(
    "INSERT INTO delegatedTasks VALUES(?,?) ON CONFLICT(thread) DO UPDATE SET data=excluded.data",
  );
  const drop = db.query("DELETE FROM delegatedTasks WHERE thread=?");
  const all = new Map<string, Delegate>();
  for (const { data } of db
    .query<{ data: string }, []>("SELECT data FROM delegatedTasks ORDER BY rowid")
    .all()) {
    const task: Delegate = JSON.parse(data);
    // Nothing works on it any more, or the app would have written its ending.
    if (!task.ending) task.cut = true;
    all.set(task.thread, task);
  }
  const waiting = new Map<string, PromiseWithResolvers<void>>();
  const save = (task: Delegate) => void write.run(task.thread, JSON.stringify(task));
  const of = (parent: string) => [...all.values()].filter((task) => task.parent === parent);
  return {
    all: () => [...all.values()],
    of,
    get: (thread: string) => all.get(thread),
    /** Called in the transaction that records the task's turn. */
    add(task: Delegate) {
      save(task);
      all.set(task.thread, task);
    },
    /** `turn` goes on with a task the app cut off, unless the parent has read that it ended. */
    resume(thread: string, turn: string) {
      const task = all.get(thread);
      if (!task?.cut || task.collected) return false;
      delete task.cut;
      delete task.ending;
      task.turn = turn;
      save(task);
      return true;
    },
    settle(task: Delegate, ending: Ending) {
      task.ending = ending;
      save(task);
      waiting.get(task.thread)?.resolve();
      waiting.delete(task.thread);
    },
    collect(tasks: Delegate[]) {
      for (const task of tasks) {
        task.collected = true;
        save(task);
      }
    },
    /** Resolves once the task has an ending. */
    async done(task: Delegate) {
      if (task.ending) return;
      if (!waiting.has(task.thread)) waiting.set(task.thread, Promise.withResolvers());
      await waiting.get(task.thread)!.promise;
    },
    forget(thread: string) {
      for (const task of [...of(thread), all.get(thread)]) {
        if (!task) continue;
        all.delete(task.thread);
        drop.run(task.thread);
        waiting.get(task.thread)?.resolve();
        waiting.delete(task.thread);
      }
    },
  };
}
