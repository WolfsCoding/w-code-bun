import { pullAddress } from "@w-code/forges/links";

export type PullFilters = {
  search: string;
  state: "open" | "closed" | "merged" | "all";
  involvement: "all" | "authored" | "reviewing";
  sort: "updated" | "newest" | "oldest" | "comments";
  author?: string;
  label?: string;
  drafts?: "only" | "hide";
  review?: "approved" | "changes_requested" | "required" | "none";
  checks?: "success" | "failure";
};
export const defaults: PullFilters = { search: "", state: "open", involvement: "all", sort: "updated" };
export type PullRef = {
  repository: string;
  number: number;
  /** The server that has it, such as `gitlab.com`. Left out for GitHub. */
  host?: string;
  /** The project it was listed in. Only the page knows it. */
  project?: string;
};
export type PullLink = PullRef & {
  title: string;
  url: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  /** The branch it merges, when known. */
  head?: string;
};
export type PullDraft = Stats & {
  repository: string;
  /** Empty on a detached HEAD. */
  branch: string;
  head: string;
  base: string;
  bases: string[];
  commits: number;
  files: number;
  title: string;
  body: string;
  /** The open pull request this branch already has. */
  existing?: PullLink;
  /** The open pull request that merges the base branch, so a new one can be stacked on it. */
  below?: PullLink;
};
export type NewPull = {
  /** The reviewed commit. */
  head: string;
  /** Created at `head` when it is not the checked out branch. */
  branch: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
};
export const mergeMethods = ["merge", "squash", "rebase"] as const;
export type MergeMethod = (typeof mergeMethods)[number];
/** A write to an existing pull request. `sha` is the head the user reviewed. */
export type PullAction =
  /** Joins the merge queue where the base branch has one. */
  | { kind: "merge"; method: MergeMethod; sha: string }
  /** Merges once every requirement is met. */
  | { kind: "autoMerge"; method: MergeMethod; sha: string }
  /** Also leaves the merge queue. */
  | { kind: "cancelAutoMerge" }
  /** The comment goes first. */
  | { kind: "close" | "reopen"; comment?: string }
  | { kind: "ready" | "draft" }
  /** Brings the commits of the base branch into its branch. */
  | { kind: "update"; method: UpdateMethod; sha: string }
  /** Only once it is merged or closed, and while the branch is still at `sha`. */
  | { kind: "deleteBranch"; branch: string; sha: string }
  /** Opens a pull request that takes a merged one back. */
  | { kind: "revert" }
  /** Lets the workflows of this commit start that wait for someone to look at the code. */
  | { kind: "approveRuns"; sha: string }
  /** Whether people with write access may push to the branch, which is in a fork. */
  | { kind: "maintainerEdits"; allow: boolean }
  | { kind: "comment"; body: string }
  /** `from` is the text the edit started from, as with `edit`. */
  | { kind: "editComment"; comment: string; body: string; from: string }
  | { kind: "deleteComment"; comment: string }
  /** On the description, a comment or a review, by ID. */
  | { kind: "react"; subject: string; reaction: Reaction; on: boolean }
  | { kind: "reply"; thread: string; body: string }
  | { kind: "resolve"; thread: string; resolved: boolean }
  | { kind: "review"; sha: string; verdict: ReviewVerdict; body: string; comments: LineComment[] }
  /** `from` is the text the edit started from. It is refused when that is no longer the text. */
  | { kind: "edit"; title: string; body: string; from: { title: string; body: string } }
  /** A team is written as owner/team, which no person's name can be. */
  | { kind: "labels" | "assignees" | "reviewers"; add: string[]; remove: string[] }
  /** `sha` is the head whose diff was on screen, since the service marks its newest version. */
  | { kind: "viewed"; path: string; viewed: boolean; sha: string }
  /** Merges it with every open pull request below it. `heads` names all of them. */
  | { kind: "mergeStack"; method: MergeMethod; stack: number; heads: StackHead[] }
  /** Rebases every branch of the stack that is not merged. `heads` names all of them. */
  | { kind: "rebaseStack"; stack: number; heads: StackHead[] }
  /** Stacks it on the open pull request whose branch it is based on. */
  | { kind: "stack" };
export type UpdateMethod = "merge" | "rebase";
export const reactions = [
  "thumbs up",
  "thumbs down",
  "laugh",
  "hooray",
  "confused",
  "heart",
  "rocket",
  "eyes",
] as const;
export type Reaction = (typeof reactions)[number];
/** By the ID of what they are on. `people` names the first few. */
export type PullReactions = Record<
  string,
  { can: boolean; given: { name: Reaction; count: number; mine: boolean; people: string[] }[] }
>;
export type StackHead = { number: number; sha: string };
export type StackLayer = Pick<PullLink, "number" | "title" | "state" | "draft"> & {
  head: string;
  sha?: string;
};
export type PullStack = {
  number: number;
  /** The branch the lowest layer merges into. */
  base: string;
  /** From the bottom up. */
  layers: StackLayer[];
};
/** What a merge of one layer lands: that layer and those below it that are not merged yet. */
export function stackThrough({ layers }: PullStack, number: number) {
  const end = layers.findIndex((layer) => layer.number === number) + 1;
  return layers.slice(0, end).filter((layer) => layer.state !== "merged");
}
/** The files this account marked, with those that changed since it did. */
export type ViewedFiles = Record<string, "viewed" | "changed">;
/** What can be picked for a pull request of this repository. */
export type PullOptions = {
  labels: { name: string; color: string }[];
  people: string[];
  /** Whether there are more than these. A search finds the others. */
  more: { labels: boolean; people: boolean };
};
export const verdicts = ["comment", "approve", "request changes"] as const;
export type ReviewVerdict = (typeof verdicts)[number];
/** A line of the diff. Removed lines are on the left, added and unchanged ones on the right. */
export type LinePlace = { line: number; side: "left" | "right" };
/** `start` is the first of several lines, which all are in one hunk. */
export type LineRange = LinePlace & { start?: LinePlace };
export type LineComment = LineRange & { path: string; body: string };
export type PullComment = {
  /** Written by an app, where the service tells. */
  bot?: boolean;
  id: string;
  author: string;
  date: string;
  body: string;
  canEdit?: boolean;
  canDelete?: boolean;
};
export type PullThread = {
  id: string;
  path: string;
  side: LineComment["side"];
  /** Unset once the line left the diff. */
  line?: number;
  start?: LinePlace;
  resolved: boolean;
  outdated: boolean;
  canReply: boolean;
  canResolve: boolean;
  comments: PullComment[];
  /** Older comments are left out. */
  partial: boolean;
};
export type MergeState = {
  /** The methods the repository and the rules of the base branch allow. */
  methods: MergeMethod[];
  preferred?: MergeMethod;
  /** Merging goes through a queue, which picks the method. */
  queue: boolean;
  /** Set once it merges by itself: the method, or "queue" while it is in the merge queue. */
  waiting?: MergeMethod | "queue";
  /** What the service said is in the way. It decides again when asked to merge. */
  blocked?: string;
};
export type Stats = { additions: number; deletions: number };
/** Some services count changed lines only for a single pull request. */
export type PullRow = PullLink &
  Partial<Stats> & {
    author: string;
    updatedAt: string;
    /** These two are only in lists, for sorting, and only where the service tells them. */
    createdAt?: string;
    comments?: number;
    labels: { name: string; color: string }[];
    review: string | null;
    checks: string | null;
    conflicts: boolean;
    /** Where it sits in its stack, counted from the base. Only in lists. */
    layer?: { position: number; size: number };
  };
export type PullPage = {
  /** The name of the service, such as "GitHub". */
  service: string;
  host?: string;
  repository: string;
  rows: PullRow[];
  /** Null when the service does not count them. */
  total: number | null;
  next: string | null;
};
export type PullDetail = PullRow & {
  /** Names the description where reactions can be put on it. */
  id?: string;
  /** The name of the service, such as "GitHub". */
  service: string;
  /** The account that is signed in. */
  viewer: string;
  /** The writes this account can ask for as the pull request stands now. */
  can: PullAction["kind"][];
  merge: MergeState;
  /** The service cannot reopen it once it is closed. */
  closesForGood?: true;
  body: string;
  base: string;
  head: string;
  sha: string;
  changedFiles: number;
  /** People and teams whose review is awaited. A team is written as owner/team. */
  requested: string[];
  assignees: string[];
  /** What a review by this account can say. */
  verdicts: ReviewVerdict[];
  /** Comments and submitted reviews, the newest first. A review has a state. */
  events: (PullComment & { state?: string })[];
  /** Conversations on lines, the one with the latest comment first. */
  threads: PullThread[];
  partial: boolean;
  /** A required one has to pass before the merge. */
  runs: { name: string; state: string; url?: string; required?: boolean }[];
  partialChecks: boolean;
  /** Commits of the base branch that its branch lacks, when that is known and can be changed. */
  behind?: number;
  /** Workflow runs that wait until someone lets them start. */
  waitingRuns?: number;
  /** Set when this account decides whether maintainers may push to its branch. */
  maintainerEdits?: boolean;
  /** The stack it belongs to, or null when that could not be read. */
  stack?: PullStack | null;
};
/** `from` is the earlier name of a renamed file. */
export type PullFile = Stats & { filename: string; patch?: string; from?: string };
export type PullCommit = { sha: string; title: string };
/** Where a pull request was checked out. */
export type CheckedOutPull = {
  link: PullLink;
  root: string;
  branch: string;
  /** A new worktree was made for it. */
  created: boolean;
  /** False when the branch was here before and has other commits than the pull request. */
  onHead: boolean;
  /** Its code comes from another repository. */
  fork: boolean;
  /** The files this took away in a folder that was in use. */
  removed: string[];
};
export function pullRef({ repository, number, host }: PullRef): PullRef {
  return { repository, number, ...(host && { host }) };
}
export function linkOf(link: PullLink): PullLink {
  const { title, state, draft, url, head } = link;
  return { ...pullRef(link), title, state, draft, url, ...(head && { head }) };
}
export function samePull(a: PullRef, b: PullRef) {
  return (
    a.number === b.number &&
    a.host === b.host &&
    a.repository.toLowerCase() === b.repository.toLowerCase()
  );
}
/** Reads the address of a pull request, or its number in the repository that is shown. */
export function pullReference(text: string, shown?: Omit<PullRef, "number">): PullRef | null {
  const number = /^#?([1-9]\d{0,9})$/.exec(text.trim())?.[1];
  if (number) return shown ? pullRef({ ...shown, number: Number(number) }) : null;
  const match =
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d{0,9})(?:\/(?:files|changes|checks|commits(?:\/[a-f0-9]+)?))?\/?(?:[?#].*)?$/i.exec(
      text.trim(),
    );
  return match
    ? { repository: match[1], number: Number(match[2]) }
    : pullAddress(text.trim(), shown?.host);
}
// W Code's list shows one blocker, while detail retains the independent signals.
export function rowStatus(row: PullRow) {
  if (row.state !== "open") return null;
  if (row.checks === "FAILURE" || row.checks === "ERROR") return row.checks;
  if (row.conflicts) return "CONFLICTING";
  if (row.review === "CHANGES_REQUESTED") return row.review;
  if (row.draft) return "DRAFT";
  if (row.checks === "PENDING" || row.checks === "EXPECTED") return row.checks;
  return row.review ?? row.checks;
}
