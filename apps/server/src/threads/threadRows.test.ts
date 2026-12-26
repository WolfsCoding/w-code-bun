import { Effect, Result } from "effect";
import { ThreadRows } from "./threadRows";
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import type { ToolStep } from "@w-code/agents";
import { withSteps } from "@w-code/contracts/transcript";
import type { Message, Thread } from "@w-code/contracts";
import { createThread } from "@w-code/web/app/state";
import { stepStore, threadRows } from "./threadRows";

const command = (id: string, more: Partial<ToolStep> = {}): ToolStep => ({
  id,
  name: "Bash",
  detail: "bun test",
  output: "ok ".repeat(500),
  status: "completed",
  ...more,
});
const turn = (id: string, steps: ToolStep[], more: Partial<Message> = {}): Message[] => [
  { role: "user", text: "ask " + id, turnId: id },
  { role: "assistant", text: "answer " + id, turnId: id, finishedAt: 1, steps, ...more },
];
const thread = (title: string, messages: Message[] = []): Thread => ({
  ...createThread("codex", { project: "p" }),
  title,
  messages,
});
/** The rows as a host finds them when it starts. */
const open = (db: Database) => {
  const steps = stepStore(db);
  return { steps, rows: threadRows(db, steps) };
};
const titles = (threads: Thread[]) => threads.map(({ title }) => title);

test("only the threads that changed are written, and the list keeps its order", () => {
  const db = new Database(":memory:");
  const { rows } = open(db);
  const [a, b, c] = [thread("A"), thread("B"), thread("C")];
  rows.write("p", "p", [a, b, c]);
  const written = () => db.query<{ n: number }, []>("SELECT total_changes() n").get()!.n;
  let before = written();
  rows.write("p", "p", [a, { ...b, title: "B2" }, structuredClone(c)]);
  expect(written() - before).toBe(1);
  before = written();
  rows.write("p", "p", [thread("New"), thread("Newer"), ...rows.read("p", "p")]);
  expect(written() - before).toBe(2);
  rows.write("p", "p", [...rows.read("p", "p").filter(({ id }) => id !== a.id), thread("End")]);
  expect(titles(rows.read("p", "p"))).toEqual(["New", "Newer", "B2", "C", "End"]);
  expect(titles(open(db).rows.read("p", "p"))).toEqual(["New", "Newer", "B2", "C", "End"]);
  expect(open(db).rows.read("other", "other")).toEqual([]);
});

test("the next start keeps the tool calls of finished turns apart and gives them back whole", () => {
  const db = new Database(":memory:");
  const sent = command("s", {
    name: "mcp__w-code__send_to_user",
    output: JSON.stringify({ sentMessage: "Look at this" }),
  });
  const asked = command("q", {
    asked: [{ question: "Which?", answer: "This", files: [{ name: "a.png", path: "/a.png" }] }],
  } as unknown as Partial<ToolStep>);
  const running = turn("4", [command("r")], { finishedAt: undefined });
  const saved = thread("A", [
    ...turn("1", [command("a"), sent]),
    ...turn("2", [asked]),
    ...turn("3", []),
    ...running,
  ]);
  open(db).rows.write("p", "p", [saved]);

  const { rows, steps } = open(db);
  const [light] = rows.read("p", "p");
  const [, first, , second, , third, , fourth] = light.messages;
  expect(first).toMatchObject({ stepCount: 2, sent: [{ stepIndex: 2, text: "Look at this" }] });
  expect(first.steps).toBeUndefined();
  expect([second, third, fourth]).toEqual([1, 3, 5].map((at) => saved.messages[at + 2]));
  expect(light.messages.map((message) => withSteps(message, steps.read))).toEqual(saved.messages);
  expect(open(db).rows.read("p", "p")).toEqual([light]);
});

test("a deleted thread takes its tool calls along, except the ones a fork still shows", () => {
  const db = new Database(":memory:");
  const parent = thread("Parent", [...turn("1", [command("a")]), ...turn("2", [command("b")])]);
  const fork = thread("Fork", parent.messages.slice(0, 2));
  open(db).rows.write("p", "p", [parent, fork]);
  const { rows, steps } = open(db);
  const [, kept] = rows.read("p", "p");
  steps.forget(parent.id, [kept]);
  expect(steps.read("1")).toHaveLength(1);
  expect(steps.read("2")).toBeUndefined();
  steps.forget(fork.id, []);
  expect(steps.read("1")).toBeUndefined();
});

test("a rejected batch rolls back SQL and leaves cached rows available for retry", () => {
  const db = new Database(":memory:");
  try {
    const steps = stepStore(db);
    const first = thread("A");
    const second = thread("B");
    Effect.runSync(
      Effect.gen(function* () {
        const rows = yield* ThreadRows;
        yield* rows.write("project", "p", [first]);
        db.run(
          "CREATE TRIGGER reject_second BEFORE INSERT ON threads WHEN json_extract(NEW.data,'$.title')='B' BEGIN SELECT RAISE(ABORT, 'rejected'); END",
        );
        const wanted = [{ ...first, title: "edited" }, second];
        const result = yield* Effect.result(rows.write("project", "p", wanted));
        expect(Result.isFailure(result) && result.failure.operation).toBe("threads.write");
        expect((yield* rows.read("project", "p"))[0]).toBe(first);
        expect(titles(open(db).rows.read("project", "p"))).toEqual(["A"]);
        db.run("DROP TRIGGER reject_second");
        yield* rows.write("project", "p", wanted);
        expect(titles(open(db).rows.read("project", "p"))).toEqual(["edited", "B"]);
      }).pipe(Effect.provide(ThreadRows.layer(db, steps))),
    );
  } finally {
    db.close();
  }
});
