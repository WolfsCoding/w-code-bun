import { Effect } from "effect";
import { providerCall } from "@w-code/forges/operation";
import { taskError } from "./runtime";
import type { Database } from "bun:sqlite";
import type { IssueProvider } from "@w-code/issues/provider";
import { defaultFilters, issueName } from "@w-code/issues/types";
import { defaults } from "@w-code/pulls/model";
import type { PullProvider } from "@w-code/pulls/provider";
import type { OpenedSchedule } from "@w-code/tasks/schedule";
import { failedFilter, type WebhookRequest } from "@w-code/tasks/template";

/** The issues or pull requests of a project. */
export type Source = {
  /** The numbers on a page, what was opened last first. */
  list(after: string | null, signal?: AbortSignal): Promise<{ numbers: number[]; next: string | null }>;
  /** One of them, as if a webhook had sent it. */
  read(number: number, signal?: AbortSignal): Promise<WebhookRequest>;
};
type Task = { id: string; cursor: number; project: string; schedule: OpenedSchedule };
type Deps = {
  now: () => number;
  source: (project: string, kind: OpenedSchedule["kind"]) => Promise<Source>;
  /** The task as it is now. Undefined when it should not look. */
  task: (id: string) => Task | undefined;
  /** Whether another run of the task may be queued now. */
  room: (task: Task) => boolean;
  /** Queues a run. `keep` runs in the transaction that records it. */
  start: (id: string, request: WebhookRequest, keep: (run: number) => void) => void;
  changed: () => void;
  /** Sets the timer for the next look. */
  arm: () => void;
};
const MINUTE = 60000;
const AFTER_FAILURE = 5 * MINUTE;
const PAGES = 5;
const REMEMBERED = 200;

const providerIO = <A>(operation: string, work: (signal: AbortSignal) => Promise<A>) =>
  providerCall(work, (cause) => taskError(operation, cause));

const request = (about: WebhookRequest["about"], fields: object): WebhookRequest => ({
  ...{ headers: {}, query: "", about },
  body: JSON.stringify(fields),
});
// Closed ones are listed too, as something can open and close between two looks.
export const issueSource = ({ list, detail }: IssueProvider): Source => ({
  async list(after) {
    const { rows, next } = await list({ ...defaultFilters, status: "all", order: "created" }, after);
    return { numbers: rows.map((row) => row.number), next };
  },
  async read(number) {
    const issue = await detail(number);
    const { title, author, url, body: text } = issue;
    const labels = issue.labels.map((label) => label.name);
    const about = { kind: "issue" as const, name: issueName(issue), title };
    return request(about, { number, title, author, url, labels, text });
  },
});
export const pullSource = ({ scope, list, detail }: PullProvider): Source => ({
  async list(after) {
    const { rows, next } = await list({ ...defaults, state: "all", sort: "newest" }, after);
    return { numbers: rows.map((row) => row.number), next };
  },
  async read(number) {
    const { title, author, url, body: text, head, base, ...pull } = await detail({ ...scope, number });
    const labels = pull.labels.map((label) => label.name);
    const about = { kind: "pull request" as const, name: "#" + number, title };
    return request(about, { number, title, author, url, labels, branch: head, base, text });
  },
});

/**
 * Looks for issues and pull requests that were opened since a task was saved. The services count
 * up, so the lowest number kept for a task tells old from new. The others are those it has dealt
 * with: a list can show a new one later than one opened after it.
 */
export function openedItems(db: Database, deps: Deps) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS openedItems(
      task TEXT NOT NULL, number INTEGER NOT NULL, run INTEGER, PRIMARY KEY(task,number));
  `);
  // A run that never started because W Code closed leaves what it was for to the next look.
  db.exec("DELETE FROM openedItems WHERE run IN (SELECT id FROM scheduledRuns WHERE outcome='waiting')");
  const of = db.query<{ number: number }, [string]>("SELECT number FROM openedItems WHERE task=?");
  const add = db.query("INSERT OR IGNORE INTO openedItems VALUES(?,?,?)");
  const drop = db.query("DELETE FROM openedItems WHERE task=?");
  const free = db.query("DELETE FROM openedItems WHERE run=?");
  const trim = db.query(
    `DELETE FROM openedItems WHERE task=?1 AND number NOT IN
      (SELECT number FROM openedItems WHERE task=?1 ORDER BY number DESC LIMIT ${REMEMBERED})`,
  );
  let closed = false;
  const looking = new Set<string>();
  const nextLook = new Map<string, number>();
  const problems = new Map<string, string>();

  /** What was opened since, the oldest first. */
  const fresh = Effect.fn("tasks.fresh")(function* (source: Source, known: Set<number>) {
    const oldest = Math.min(...known);
    const found: number[] = [];
    let after: string | null = null;
    for (let page = 0; page < PAGES; page++) {
      const { numbers, next } = yield* providerIO("list", (signal) => source.list(after, signal));
      const unknown = numbers.filter((number) => number > oldest && !known.has(number));
      found.push(...unknown);
      if (!next || unknown.length < numbers.length) break;
      after = next;
    }
    return [...new Set(found)].sort((a, b) => a - b);
  });
  const start = Effect.fn("tasks.opened")(function* ({ id, cursor, project, schedule: { kind } }: Task) {
    const source = yield* providerIO("source", () => deps.source(project, kind));
    for (const number of yield* fresh(source, new Set(of.all(id).map((item) => item.number)))) {
      // The task can be saved anew, switched off or removed at any time here.
      const current = () => {
        const task = closed ? undefined : deps.task(id);
        return task?.cursor === cursor ? task : undefined;
      };
      const before = current();
      // What there is no room for is found again.
      if (!before || !deps.room(before)) return;
      const item = yield* providerIO("read", (signal) => source.read(number, signal));
      const task = current();
      if (!task) return;
      if (failedFilter(task.schedule.filters ?? [], item)) add.run(id, number, null);
      else deps.start(id, item, (run) => add.run(id, number, run));
      trim.run(id);
    }
  });
  return {
    /** When a task looks again. Null while it does. */
    next: (id: string) => (looking.has(id) ? null : (nextLook.get(id) ?? deps.now())),
    /** Why the last look failed. */
    problem: (id: string) => problems.get(id),
    look: Effect.fn("tasks.poll")(function* (task: Task) {
      const { id } = task;
      if (looking.has(id) || (nextLook.get(id) ?? 0) > deps.now()) return;
      looking.add(id);
      const problem = yield* start(task).pipe(
        Effect.match({ onSuccess: () => undefined, onFailure: (error) => error.message }),
        Effect.ensuring(Effect.sync(() => looking.delete(id))),
      );
      if (closed) return;
      nextLook.set(id, deps.now() + (problem ? AFTER_FAILURE : MINUTE));
      const same = problems.get(id) === problem;
      if (problem) problems.set(id, problem);
      else problems.delete(id);
      if (same) deps.arm();
      else deps.changed();
    }),
    /** The number that everything new is above. Throws when the service does not answer. */
    newest: Effect.fn("tasks.newest")(function* (project: string, kind: OpenedSchedule["kind"]) {
      const source = yield* providerIO("source", () => deps.source(project, kind));
      let after: string | null = null;
      do {
        const { numbers, next } = yield* providerIO("list", (signal) => source.list(after, signal));
        if (numbers.length) return Math.max(...numbers);
        after = next;
      } while (after);
      return 0;
    }),
    /** Lets a task count from this number on. */
    mark(id: string, number: number) {
      drop.run(id);
      add.run(id, number, null);
      problems.delete(id);
      nextLook.set(id, deps.now() + MINUTE);
    },
    /** Lets what this run was for start another one. */
    free: (run: number) => void free.run(run),
    forget(id: string) {
      drop.run(id);
      problems.delete(id);
      nextLook.delete(id);
    },
    close() {
      closed = true;
    },
  };
}
