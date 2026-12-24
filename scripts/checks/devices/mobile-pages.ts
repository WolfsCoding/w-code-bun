// Run after build:web, and after `bun run web` in apps/mobile. The pages of the phone app next to its
// threads, against a real host. GitHub is one in memory behind a stand-in for gh, and the issues are
// answered in the phone's network. Screenshots go to the folder given, or artifacts/mobile.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { IssueDetail, IssueFilters, IssueRef, NewIssue } from "../../../packages/issues/types";
import { fakeGithub, fakePull, repository, sha } from "../../fixtures/fakeGithub";
import { computer, phoneApp, phoneNetwork } from "../../fixtures/phoneApp";

const app = await phoneApp(resolve(process.argv[2] ?? "artifacts/mobile"));
const { phone, button, row, shot, pairWith } = app;
const pulls = [
  fakePull(284, "Make project search match names and tags"),
  {
    ...fakePull(283, "Keep keyboard focus on the active result", "kai"),
    status: "BLOCKED",
    checks: [
      { name: "Unit tests", conclusion: "SUCCESS" },
      { name: "Build workbench", conclusion: "FAILURE", required: true },
    ],
    comments: [{ author: "kai", body: "Ready for another look.", minutes: 90 }],
    threads: [
      {
        path: "src/search.ts",
        line: 11,
        comments: [{ author: "lena", body: "Should this trim the term first?", minutes: 60 }],
      },
    ],
  },
  { ...fakePull(281, "Group projects by activity"), state: "MERGED" as const },
];

// The issues as gap-issues sends them, which says what can be written.
const written: unknown[] = [];
const minutes = (count: number) => new Date(Date.now() - count * 60_000).toISOString();
const comment = (id: string, author: string, ago: number, body: string) => ({
  ...{ id, author, body },
  createdAt: minutes(ago),
  url: "",
});
const issue = (number: number, title: string) => ({
  service: "GitHub",
  ...{ repository, number, title, state: "OPEN" as "OPEN" | "CLOSED", stateReason: null },
  url: `https://github.com/${repository}/issues/${number}`,
  author: "sana",
  createdAt: minutes(3000),
  closedAt: null,
  updatedAt: minutes(number),
  labels: [{ name: "bug", color: "d73a4a" }],
  assignees: ["avery"],
  commentCount: 2,
  comments: [comment("2", "avery", 12, "The fix should also cover clearing a **tag filter**.")],
  older: "older" as string | null,
  body: "Clearing the query leaves the keyboard without a focus target.\n\n<!-- A template's hint -->",
  events: [],
  reactions: [],
  pulls: [],
  writable: false,
  can: ["comment", "status"],
  status: "Open",
  statuses: [{ id: "COMPLETED", name: "Close as completed", state: "CLOSED", stateReason: "COMPLETED" }],
});
const issues = Array.from({ length: 24 }, (_, i) =>
  issue(48 - i, i ? "Avoid duplicate results, case " + i : "Keyboard focus gets lost"),
);
function answer(method: string, args: any[]): unknown {
  if (!/issue/i.test(method)) return;
  const [, first, second] = args;
  if (method === "issueSources") return [];
  if (method === "issueList") {
    const { status, q } = first as IssueFilters;
    const found = issues.filter(
      ({ state, title }) =>
        (status === "all" || state.toLowerCase() === status) && title.toLowerCase().includes(q),
    );
    const start = Number(second ?? 0);
    const next = start + 20 < found.length ? String(start + 20) : null;
    return {
      ...{ service: "GitHub", repository, creates: true, next },
      rows: found.slice(start, start + 20),
    };
  }
  const item = issues.find(({ number }) => number === (first as IssueRef).number);
  if (method === "issueDetail") return item satisfies IssueDetail | undefined;
  if (method === "issueComments")
    return { comments: [comment("1", "kai", 75, "I can reproduce this.")], older: null };
  if (method === "issueAction") {
    written.push(second);
    if (second.kind === "comment") item!.comments.push(comment("3", "maya", 0, second.body));
    else Object.assign(item!, { state: "CLOSED", status: "Closed", statuses: [] });
    return null;
  }
  if (method === "createIssue") {
    const { title, body } = second as NewIssue;
    issues.unshift({ ...issue(49, title), body, comments: [], commentCount: 0, older: null });
    return issues[0];
  }
}

let resets = 2;
let weekly = 91;
const hour = 3_600_000;
const desk = await computer("Desk", {
  async run({ prompt }, emit) {
    emit({ type: "text", value: "Done with: " + prompt.split("Current request:\n").at(-1) });
    emit({ type: "usage", value: { input: 120_000, output: 4_000, model: "gpt-test" } });
  },
  prices: async (models) =>
    Object.fromEntries(
      models
        .filter(Boolean)
        .map((model) => [model, { input: 1e-6, output: 1e-5, cacheRead: 1e-7, cacheWrite: 1e-6 }]),
    ),
  limits: async () => [
    {
      provider: "codex",
      checkedAt: Date.now(),
      resets: { count: resets, expiresAt: Date.now() + 300 * hour },
      windows: [
        { label: "Session", usedPercent: 38, minutes: 300, resetsAt: Date.now() + 2 * hour },
        { label: "Weekly", usedPercent: weekly, minutes: 10080, resetsAt: Date.now() + 70 * hour },
      ],
    },
    { provider: "claude", checkedAt: Date.now(), error: "Claude Code did not report its limits." },
  ],
  redeem: async () => {
    resets--;
    weekly = 0;
    return "reset";
  },
});
await desk.git("init", "-q", "-b", "main");
await desk.git("remote", "add", "origin", `https://github.com/${repository}.git`);
const github = await fakeGithub(desk.profile, pulls);
await desk.access({ type: "network", mode: "lan" });
const { code } = await desk.access({ type: "code" });
const link = new URL(code!.links.find(({ url }) => url.startsWith("http://127.0.0.1:"))!.url);
const near = phoneNetwork(link.origin, answer);
const back = () => button(phone, "Back").click();
const menu = () => button(phone, "Menu").click();
const text = (value: string | RegExp) =>
  phone.getByText(value, { exact: typeof value === "string" }).first();
try {
  await phone.goto(app.url);
  await pairWith(near.url + "/pair" + link.hash, "Connect without encryption");
  await button(phone, "Connect without encryption").click();
  await row("Improve project search").waitFor();
  await menu();
  await shot(phone, "20-menu");

  // Pull requests: the list, one with its conversation, and what can be written to it.
  await row("Pull requests").click();
  await row("Keep keyboard focus").getByText("Checks failed").waitFor();
  await shot(phone, "21-pulls");
  await button(phone, "Filter").click();
  await row("Merged").click();
  await shot(phone, "21-pull-filter");
  await button(phone, "Done").click();
  await row("Group projects by activity").waitFor();
  assert.equal(await row("Keep keyboard focus").count(), 0);
  await button(phone, "Filter").click();
  await row("Open").click();
  await button(phone, "Done").click();
  await row("Keep keyboard focus").click();
  await text("1 of 2 checks failed").waitFor();
  await text("Should this trim the term first?").waitFor();
  await shot(phone, "22-pull");
  await phone.getByLabel("Reply", { exact: true }).fill("It does now.");
  // Another screen in between does not lose what was typed.
  await back();
  await row("Keep keyboard focus").click();
  await button(phone, "Send reply").click();
  await text("It does now.").waitFor();
  await button(phone, "Resolve").click();
  await text("2 comments · resolved").waitFor();
  assert.deepEqual(
    github.writes.map(({ name }) => name),
    ["addPullRequestReviewThreadReply", "resolveReviewThread"],
  );
  await button(phone, "Request changes…").click();
  await phone.getByLabel("What should change?").fill("Please add a test.");
  await shot(phone, "22-review");
  await button(phone, "Request changes with this text").click();
  await text(/^maya · Changes requested/).waitFor();
  const review = github.writes.at(-1)!;
  assert.equal(review.input.event, "REQUEST_CHANGES");
  assert.equal(review.input.commitOID, sha("a3"));

  // A line of its diff.
  await button(phone, "Files (2)").click();
  await row("search.ts").click();
  await phone.getByRole("button", { name: /toLowerCase\(\).includes\(term\)$/ }).click();
  await phone.getByLabel("Comment on this line").fill("Nice");
  await shot(phone, "23-line");
  await button(phone, "Comment").click();
  await phone.getByLabel("Comment on this line").waitFor({ state: "detached" });
  const [onLine] = github.writes.at(-1)!.input.threads;
  assert.deepEqual([onLine.path, onLine.line, onLine.side], ["src/search.ts", 10, "RIGHT"]);
  await shot(phone, "23-diff");
  await back();

  // A merge asks first, and what the service refuses stays readable.
  await row("Make project search match").click();
  await menu();
  await shot(phone, "24-pull-menu");
  await row("Squash and merge").click();
  github.refuse("mergePullRequest", "Head branch was modified. Review and try the merge again.");
  await button(phone, "Merge").click();
  await text(/Head branch was modified/).waitFor();
  await shot(phone, "24-refused");
  github.refuse("mergePullRequest");
  await button(phone, "Merge").click();
  await text(/^Merged/).waitFor();
  assert.equal(github.find(284).state, "MERGED");
  assert.equal(github.writes.at(-1)!.input.mergeMethod, "SQUASH");

  // A thread about it is linked to it from its start.
  await menu();
  await row("New thread about this").click();
  const message = phone.getByLabel("Message", { exact: true });
  await message.fill((await message.inputValue()) + "Write the release note");
  await shot(phone, "25-about");
  await button(phone, "Start").click();
  await text(/^Done with: Pull request #284/).waitFor();
  await menu();
  await row("Pull request #284").click();
  await text(/^Merged/).waitFor();
  await back();
  await back();
  await back();
  await back();

  // Issues: two pages, a search, one with older comments, and writing where the computer allows it.
  await menu();
  await row("Issues").click();
  await row("Keyboard focus").waitFor();
  await shot(phone, "26-issues");
  await row("Avoid duplicate results, case 19").scrollIntoViewIfNeeded();
  await row("Avoid duplicate results, case 23").waitFor();
  await phone.getByLabel("Search issues").fill("keyboard");
  await row("Avoid duplicate results").first().waitFor({ state: "detached" });
  await row("Keyboard focus").click();
  await button(phone, "Show older comments").click();
  await text("I can reproduce this.").waitFor();
  assert.equal(await text(/template's hint/).count(), 0);
  await shot(phone, "27-issue");
  await phone.getByLabel("Leave a comment").fill("On it.");
  await button(phone, "Comment").click();
  await text("On it.").waitFor();
  await menu();
  await row("Close as completed").click();
  await button(phone, "Close as completed").click();
  await text(/^Closed · sana/).waitFor();
  assert.deepEqual(written, [
    { kind: "comment", body: "On it." },
    { kind: "status", status: "COMPLETED" },
  ]);
  await back();
  await button(phone, "Clear").click();
  await button(phone, "New issue").click();
  await phone.getByLabel("Title").fill("Search is slow");
  await phone.getByLabel("Description").fill("With 5,000 projects.");
  await shot(phone, "28-new-issue");
  await button(phone, "Create issue").click();
  await text("With 5,000 projects.").waitFor();
  await back();
  await back();

  // A task is made, runs by hand, and its thread opens although no workbench has told of it.
  await menu();
  await row("Scheduled tasks").click();
  await text(/^No scheduled tasks/).waitFor();
  await button(phone, "Add task").click();
  await phone.getByLabel("Name").fill("Morning report");
  await phone.getByLabel("Prompt").fill("Report what changed");
  await row("When").click();
  await row("On chosen days").click();
  await button(phone, "Fri").click();
  await phone.getByLabel(/^Time/).fill("7.5");
  await button(phone, "Add task").click();
  await text("Enter the time with 24 hours, such as 09:00.").waitFor();
  await phone.getByLabel(/^Time/).fill("7:30");
  await shot(phone, "30-new-task");
  await button(phone, "Add task").click();
  await row("Morning report").click();
  await text(/^Next run /).waitFor();
  await button(phone, "Run now").click();
  await row(".*Run by hand. Completed").waitFor();
  await shot(phone, "31-task");
  await row(".*Run by hand. Completed").click();
  await text("Done with: Report what changed").waitFor();
  await back();
  await phone.getByRole("switch", { name: "Run on its schedule" }).click();
  await text("Off").waitFor();
  await menu();
  await row("Edit").click();
  await row("When").getByText("On chosen days").waitFor();
  assert.equal(await phone.getByLabel(/^Time/).inputValue(), "07:30");
  await phone.getByLabel("Name").fill("Evening report");
  await button(phone, "Save task").click();
  await phone.getByRole("heading", { name: "Evening report" }).waitFor();
  await back();
  await phone.getByRole("switch", { name: "Pause all" }).click();
  await shot(phone, "32-tasks");
  await row("Evening report").click();
  await menu();
  await row("Remove…").click();
  await button(phone, "Remove task").click();
  await text(/^No scheduled tasks/).waitFor();
  await back();

  // Usage: what is left, a reset that asks first, and what was used.
  await menu();
  await row("Usage").click();
  await text("9% left").waitFor();
  await text(/tokens$/).waitFor();
  await shot(phone, "33-usage");
  await button(phone, "Use…").click();
  await shot(phone, "33-reset");
  await button(phone, "Use credit").click();
  await text("100% left").waitFor();
  assert.equal(resets, 1);
  // One thread about the pull request and one run of the task, with 124,000 tokens each.
  await text("248K tokens").waitFor();
  await text(/^\$0\.32 at list prices · 2 turns/).waitFor();
  await row("Range").click();
  await row("Past 24h").click();
  await text("248K tokens").waitFor();
  await text("gpt-test").scrollIntoViewIfNeeded();
  await shot(phone, "34-tokens");
  await back();

  assert.deepEqual(app.errors, []);
  console.log("The pages of the phone app work.");
} catch (error) {
  await shot(phone, "failed-pages");
  console.error(app.errors);
  throw error;
} finally {
  await app.close();
  await near.close();
  await github.close();
  await desk.close().catch(console.warn);
}
