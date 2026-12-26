import { expect, test } from "bun:test";
import type { PullDetail } from "@w-code/pulls/model";
import { pullDetail } from "./agentRows";

const comment = (body: string, author = "Lee") => ({ id: "c", author, date: "2026-04-02", body });
const thread = (id: string, resolved: boolean) => ({
  ...{ id, path: "a.ts", side: "right" as const, line: 3, resolved, outdated: false },
  ...{ canReply: true, canResolve: true, partial: false, comments: [comment("Rename this")] },
});
const report = `Checks ran.
<!-- internal state -->
<details><summary><img alt="failed" src="x"> 2 files</summary>
<details><summary>Inner</summary>long text</details>
</details>
\`<details>\` stays in code.`;
const item: PullDetail = {
  ...{ repository: "lee/app", number: 7, title: "Search", state: "open", draft: false, url: "u" },
  ...{ author: "Lee", updatedAt: "2026-04-02", review: null, checks: "FAILURE", conflicts: false },
  ...{ service: "GitHub", viewer: "Kim", can: ["merge"], body: "<!-- template -->Text", base: "main" },
  ...{ head: "search", sha: "abc", changedFiles: 1, requested: [], assignees: [], partial: false },
  ...{ labels: [{ name: "bug", color: "ff0000" }], verdicts: ["comment"], partialChecks: false },
  merge: { methods: ["squash"], queue: false },
  runs: [
    { name: "test", state: "FAILURE", url: "log" },
    { name: "lint", state: "SUCCESS", url: "log" },
    { name: "docs", state: "SKIPPED" },
    { name: "build", state: "IN_PROGRESS" },
  ],
  threads: [thread("open", false), thread("done", true)],
  events: [
    { ...comment(report, "bot"), state: "COMMENTED" },
    { ...comment(""), state: "COMMENTED" },
    { ...comment(""), state: "APPROVED" },
  ],
};

test("a pull request shows what is left to do, and counts the rest", () => {
  const read = pullDetail(item);
  expect(read.runs).toEqual([
    { name: "test", state: "FAILURE", url: "log" },
    { name: "build", state: "IN_PROGRESS" },
  ]);
  expect(read).toMatchObject({ passedRuns: 2, resolvedThreads: 1, sha: "abc", labels: ["bug"] });
  expect(read.threads.map(({ id }) => id)).toEqual(["open"]);
  // An agent that edits the description must not lose what is hidden in it.
  expect(read.body).toBe("<!-- template -->Text");
  expect(read.events.map(({ state, body }) => [state, body])).toEqual([
    ["COMMENTED", "Checks ran.\n\n[Folded, 126 characters: failed 2 files]\n`<details>` stays in code."],
    ["APPROVED", ""],
  ]);
  for (const name of ["draft", "conflicts", "viewer", "review"]) expect(read).not.toHaveProperty(name);
});

test("everything comes back when asked for", () => {
  const read = pullDetail(item, true);
  expect(read.runs).toHaveLength(4);
  expect(read.threads.map(({ id }) => id)).toEqual(["open", "done"]);
  expect(read.events[0].body).toBe(report);
  expect(read).not.toHaveProperty("passedRuns");
});
