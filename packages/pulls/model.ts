export type PullFilters = {
  search: string;
  state: "open" | "closed" | "merged" | "all";
  involvement: "all" | "authored" | "reviewing";
  sort: "updated" | "newest" | "oldest" | "comments";
};
export const defaults: PullFilters = { search: "", state: "open", involvement: "all", sort: "updated" };
export type PullRef = { repository: string; number: number };
export type PullLink = PullRef & {
  title: string;
  url: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
};
export type Stats = { additions: number; deletions: number };
export type PullRow = PullLink &
  Stats & {
    author: string;
    updatedAt: string;
    labels: { name: string; color: string }[];
    review: string | null;
    checks: string | null;
    conflicts: boolean;
  };
export type PullPage = {
  repository: string;
  rows: PullRow[];
  total: number;
  next: string | null;
};
export type PullDetail = PullRow & {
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
export function linkOf({ repository, number, title, state, draft, url }: PullLink): PullLink {
  return { repository, number, title, state, draft, url };
}
export function samePull(a: PullRef, b: PullRef) {
  return a.number === b.number && a.repository.toLowerCase() === b.repository.toLowerCase();
}
export function pullReference(text: string, repository?: string): PullRef | null {
  const match =
    /^(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/|#?)([1-9]\d{0,9})\/?(?:[?#].*)?$/i.exec(
      text.trim(),
    );
  const repo = match?.[1] || repository;
  return match && repo ? { repository: repo, number: Number(match[2]) } : null;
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
