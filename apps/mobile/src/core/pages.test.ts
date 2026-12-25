import { expect, test } from "bun:test";
import type { IssueDetail } from "../../../../packages/issues/types";
import type { PullDetail, PullThread } from "../../../../packages/pulls/model";
import { createThread } from "../../../workbench/app/state";
import { writesOf } from "./issues";
import type { Open } from "./phone";
import { placesOf } from "./places";
import { activityOf, offersOf, statusOf } from "./pulls";

const pull = (more: Partial<PullDetail> = {}): PullDetail => ({
  repository: "northstar/orbit",
  number: 7,
  title: "Search tags",
  url: "https://github.com/northstar/orbit/pull/7",
  state: "open",
  draft: false,
  author: "maya",
  updatedAt: "2026-12-01T10:00:00Z",
  labels: [],
  review: null,
  checks: "SUCCESS",
  conflicts: false,
  service: "GitHub",
  viewer: "maya",
  can: [],
  merge: { methods: ["merge", "squash"], preferred: "squash", queue: false },
  body: "",
  base: "main",
  head: "feat/tags",
  sha: "abc",
  changedFiles: 1,
  requested: [],
  assignees: [],
  verdicts: ["comment"],
  events: [],
  threads: [],
  partial: false,
  runs: [],
  partialChecks: false,
  ...more,
});
const titles = (item: PullDetail) => offersOf(item).map(({ title }) => title);

test("projects are listed by their last use, with the computer once there are several", () => {
  const open = (label: string, projects: [string, number][]) =>
    ({
      session: { computer: { id: label, label } },
      view: {
        projects: projects.map(([id]) => ({ id, name: id, root: "/" + id })),
        threads: projects.map(([project, updated]) => ({
          ...createThread("codex", { project }),
          updated,
        })),
      },
    }) as unknown as Open;
  const desk = open("Desk", [
    ["orbit", 1],
    ["atlas", 3],
  ]);
  const studio = open("Studio", [["orbit", 2]]);
  expect(placesOf([desk]).map(({ title }) => title)).toEqual(["atlas", "orbit"]);
  const both = placesOf([desk, studio]);
  expect(both.map(({ title }) => title)).toEqual(["atlas · Desk", "orbit · Studio", "orbit · Desk"]);
  expect(new Set(both.map(({ key }) => key)).size).toBe(3);
});

test("only what the account can do is offered, with its preferred merge first", () => {
  expect(offersOf(pull())).toEqual([]);
  const item = pull({ can: ["merge", "draft", "close"] });
  expect(titles(item)).toEqual([
    "Squash and merge",
    "Create a merge commit",
    "Convert to draft",
    "Close pull request…",
  ]);
  const [merge, , draft] = offersOf(item);
  // The commit that was on screen, so that a newer one is refused.
  expect(merge.action).toEqual({ kind: "merge", method: "squash", sha: "abc" });
  expect(merge.ask?.title).toBe("Merge #7?");
  expect(draft.ask).toBeUndefined();
});
test("a merge that may be refused says why, and a queue is one offer", () => {
  const blocked = pull({
    can: ["merge"],
    merge: { methods: ["squash"], queue: false, blocked: "A review is missing." },
  });
  expect(offersOf(blocked)[0].ask?.text).toContain("GitHub may refuse this now. A review is missing.");
  const queue = pull({ can: ["merge"], merge: { methods: ["merge", "squash"], queue: true } });
  expect(titles(queue)).toEqual(["Merge when ready"]);
});
test("a stack is merged as a whole, up to the pull request on screen", () => {
  const layer = (number: number, state: "open" | "merged" = "open") => ({
    ...{ number, title: "Part " + number, state, draft: false },
    ...{ head: "b" + number, sha: "s" + number },
  });
  const stack = { number: 1, base: "main", layers: [layer(5, "merged"), layer(6), layer(7), layer(8)] };
  const [offer] = offersOf(pull({ can: ["mergeStack", "merge"], stack }));
  expect(offer.action).toEqual({
    kind: "mergeStack",
    method: "squash",
    stack: 1,
    heads: [
      { number: 6, sha: "s6" },
      { number: 7, sha: "s7" },
    ],
  });
  expect(offer.ask?.text).toContain("#6 Part 6\n#7 Part 7");
});
test("the one thing in the way of a pull request is its status", () => {
  expect(statusOf(pull())).toBe("Checks passed");
  expect(statusOf(pull({ conflicts: true }))).toBe("Conflicts");
  expect(statusOf(pull({ checks: "FAILURE", conflicts: true }))).toBe("Checks failed");
  expect(statusOf(pull({ state: "merged", checks: "FAILURE" }))).toBe("Merged");
});
test("comments, reviews and conversations are told in their order", () => {
  const said = (id: string, date: string, body = "Text") => ({ id, date, body, author: "kai" });
  const thread = { id: "line", comments: [said("a", "1"), said("b", "3")] } as unknown as PullThread;
  const events = [
    { ...said("approved", "4", ""), state: "APPROVED" },
    // The review that only wraps the comment on the line.
    { ...said("wrapper", "3", ""), state: "COMMENTED" },
    said("comment", "2"),
  ];
  expect(activityOf(pull({ events, threads: [thread] })).map(({ id }) => id)).toEqual([
    "comment",
    "line",
    "approved",
  ]);
});

test("nothing can be written to an issue unless the computer says so", () => {
  const issue = { state: "OPEN" } as IssueDetail;
  expect(writesOf(issue)).toEqual({ status: "Open", canComment: false, moves: [] });
  const statuses = [{ id: "done", name: "Done" }];
  expect(writesOf({ ...issue, status: "In progress", can: ["comment"], statuses })).toEqual({
    status: "In progress",
    canComment: true,
    moves: [],
  });
  expect(writesOf({ ...issue, can: ["status"], statuses }).moves).toEqual(statuses);
});
