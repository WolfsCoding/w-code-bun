import { expect, test } from "bun:test";
import type { IssueDetail } from "@w-code/issues/types";
import type { PullDetail } from "@w-code/pulls/model";
import { mentionLink } from "@w-code/contracts/mentions";
import { readReferences, type ReadReference } from "./references";

const pull = {
  number: 12,
  title: "Trim the query",
  url: "https://github.com/north/orbit/pull/12",
  state: "open",
  draft: false,
  author: "maya",
  head: "trim",
  base: "main",
  body: "Trims before matching.",
  changedFiles: 2,
  additions: 8,
  deletions: 3,
  checks: "SUCCESS",
  review: "CHANGES_REQUESTED",
  events: [{ author: "lin", date: "2026-10-01T08:00:00Z", body: "Looks good" }],
  threads: [
    {
      path: "src/search.ts",
      line: 4,
      comments: [{ author: "kai", date: "2026-10-02T08:00:00Z", body: "Add a test" }],
    },
  ],
} as unknown as PullDetail;
const issue = {
  number: 3,
  title: "Search is slow",
  url: "https://github.com/north/orbit/issues/3",
  state: "OPEN",
  author: "lin",
  labels: [{ name: "bug", color: "" }],
  assignees: [],
  body: "x".repeat(9000),
  comments: [
    { id: "1", author: "kai", createdAt: "", body: "older", url: "" },
    { id: "2", author: "kai", createdAt: "", body: "newer", url: "" },
  ],
} as unknown as IssueDetail;
const link = (kind: "pull" | "issue", number: number, title = "") =>
  mentionLink(title, { kind, repository: "north/orbit", number });
const never = new AbortController().signal;

test("the agent gets what a pull request and an issue say, each once", async () => {
  const read: ReadReference = { pull: async () => pull, issue: async () => issue };
  const steps: string[] = [];
  const text = await readReferences(
    `Review ${link("pull", 12, "Trim")}, ${link("issue", 3)} and ${link("pull", 12, "Trim")}`,
    read,
    never,
    (label, status) => steps.push(label + " " + status),
  );
  expect(text).toContain("open, by maya, branch `trim` into `main`, 2 files changed, +8 -3");
  expect(text).toContain("review changes requested");
  expect(text).toContain("Trims before matching.");
  expect(text).toContain("kai on src/search.ts:4: Add a test\n\nlin: Looks good");
  expect(text.indexOf("newer")).toBeLessThan(text.indexOf("older"));
  expect(text.length).toBeLessThan(10000);
  expect(steps.toSorted()).toEqual([
    "#12 Trim completed",
    "#12 Trim running",
    "#3 completed",
    "#3 running",
  ]);
});

test("a lookup that fails leaves the message with its link and the reason", async () => {
  const read: ReadReference = {
    pull: async () => {
      throw Error("Sign in to GitHub");
    },
    issue: async () => issue,
  };
  const steps: string[] = [];
  const text = await readReferences(link("pull", 12), read, never, (_, status, problem) =>
    steps.push(status + (problem ? ": " + problem : "")),
  );
  expect(text).toBe("\n\n#12 could not be looked up (Sign in to GitHub). Only its link is known.");
  expect(steps).toEqual(["running", "failed: Sign in to GitHub"]);
  expect(await readReferences("No mention of #12", read, never, () => {})).toBe("");
});

test("stopping the turn stops waiting for GitHub", async () => {
  const stop = new AbortController();
  const read: ReadReference = { pull: () => new Promise(() => {}), issue: async () => issue };
  const reading = readReferences(link("pull", 12), read, stop.signal, () => {});
  stop.abort();
  expect(reading).rejects.toThrow();
});
