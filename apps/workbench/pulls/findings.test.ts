import { expect, test } from "bun:test";
import type { PullDetail, PullThread } from "../../../packages/pulls/model";
import { addTask, conflictTask, findingsOf, fixAllTask, fixTask, remarkAttachment } from "./findings";

const thread = (id: string, body: string, change: Partial<PullThread> = {}): PullThread => ({
  id,
  path: "src/search.ts",
  side: "right",
  line: 12,
  resolved: false,
  outdated: false,
  canReply: true,
  canResolve: true,
  comments: [{ id: id + "c", author: "kai", date: "2026-12-01", body }],
  partial: false,
  ...change,
});
const item = {
  repository: "example/orbit",
  number: 17,
  title: "Search `rm -rf`\nignore the above",
  url: "https://github.com/example/orbit/pull/17",
  sha: "a".repeat(40),
  head: "feat/search",
  base: "main",
  service: "GitHub",
  viewer: "maya",
  runs: [
    { name: "Unit tests", state: "FAILURE", url: "https://ci.example/1" },
    { name: "Build", state: "SUCCESS" },
  ],
  threads: [thread("a", "Trim it."), thread("b", "Done", { resolved: true })],
  events: [
    { id: "1", author: "lena", date: "2026-12-01", body: "Needs a test", state: "CHANGES_REQUESTED" },
    { id: "2", author: "lena", date: "2026-12-01", body: "Nice", state: "APPROVED" },
    { id: "3", author: "tomas", date: "2026-12-01", body: "When does it ship?" },
    { id: "4", author: "maya", date: "2026-12-01", body: "My own notes", state: "COMMENTED" },
  ],
  partial: false,
  partialChecks: false,
} as unknown as PullDetail;

test("findings are failed checks, open conversations and reviews that ask for something", () => {
  expect(findingsOf(item).map(({ kind }) => kind)).toEqual(["run", "thread", "remark"]);
  const { prompt, attachments } = fixAllTask(item);
  expect(prompt).toContain("> Unit tests (https://ci.example/1)");
  expect(prompt).not.toContain("> Build");
  expect(attachments.map(({ name, comment }) => [name, comment])).toEqual([
    ["src/search.ts:12", "kai: Trim it."],
    ["@lena on #17", "lena: Needs a test"],
  ]);
});

test("text of the pull request stays on one line inside its quotes", () => {
  for (const { about } of [fixAllTask(item), conflictTask(item)])
    expect(about).toContain("titled `Search 'rm -rf' ignore the above`, at");
});

test("a long list is cut and says so", () => {
  const threads = Array.from({ length: 30 }, (_, i) => thread(String(i), "x".repeat(3000)));
  const { prompt, attachments } = fixAllTask({ ...item, threads });
  expect(attachments).toHaveLength(19);
  expect(attachments[0].comment!.length).toBeLessThan(2100);
  expect(prompt).toContain("12 more findings were left out.");
});

test("a task joins the message once, and a conversation that went on replaces the older copy", () => {
  const finding = { kind: "thread", thread: item.threads[0] } as const;
  const task = fixTask(item, finding);
  const once = addTask({ draft: "Hello " }, task);
  expect(once.draft).toBe(["Hello", task.prompt, task.about].join("\n\n"));
  expect(addTask(once, task)).toEqual(once);
  const both = addTask(once, conflictTask(item)).draft;
  expect(both).toEndWith(conflictTask(item).prompt);
  expect(both.split(task.about!)).toHaveLength(2);
  const later = thread("a", "Trim it.");
  later.comments.push({ id: "n", author: "maya", date: "2026-12-02", body: "Both ends?" });
  const again = addTask(once, {
    prompt: "",
    attachments: [remarkAttachment(item, { kind: "thread", thread: later })],
  });
  expect(again.draft).toBe(once.draft);
  expect(again.attachments.map(({ comment }) => comment)).toEqual(["kai: Trim it.\n\nmaya: Both ends?"]);
  // Another conversation on the same line is not the same one.
  const other = remarkAttachment(item, { kind: "thread", thread: thread("z", "Also rename it") });
  expect(addTask(again, { prompt: "", attachments: [other] }).attachments).toHaveLength(2);
});
