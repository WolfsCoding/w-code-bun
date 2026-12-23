import { pullAddress } from "../forges/links";

export type PullFilters = {
  search: string;
  state: "open" | "closed" | "merged" | "all";
  involvement: "all" | "authored" | "reviewing";
  sort: "updated" | "newest" | "oldest" | "comments";
};
export const defaults: PullFilters = { search: "", state: "open", involvement: "all", sort: "updated" };
export type PullRef = {
  repository: string;
  number: number;
  /** The server that has it, such as `gitlab.com`. Left out for GitHub. */
  host?: string;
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
  | { kind: "close" | "reopen" | "ready" | "draft" };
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
    labels: { name: string; color: string }[];
    review: string | null;
    checks: string | null;
    conflicts: boolean;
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
  /** The name of the service, such as "GitHub". */
  service: string;
  /** The account that is signed in. */
  viewer: string;
  /** The writes this account can ask for as the pull request stands now. */
  can: PullAction["kind"][];
  merge: MergeState;
  body: string;
  base: string;
  head: string;
  sha: string;
  changedFiles: number;
  requested: string[];
  assignees: string[];
  events: {
    author: string;
    date: string;
    body: string;
    state?: string;
    location?: string;
    resolved?: boolean;
  }[];
  partial: boolean;
  runs: { name: string; state: string; url?: string }[];
  partialChecks: boolean;
};
export type PullFile = Stats & { filename: string; patch?: string };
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
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d{0,9})\/?(?:[?#].*)?$/i.exec(
    text.trim(),
  );
  return match ? { repository: match[1], number: Number(match[2]) } : pullAddress(text.trim());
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
