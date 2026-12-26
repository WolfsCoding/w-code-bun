// What agents read of pull requests and issues: everything they can act on, without what only the
// pages need. Which checks and comments are left out follows T3 Code's pull request toolkit.
import type { IssueComment, IssueDetail, IssuePage, IssueRow } from "@w-code/issues/types";
import type { PullComment, PullDetail, PullPage, PullRow } from "@w-code/pulls/model";
import { successes } from "@w-code/pulls/watch";

const maxText = 8000;
export const clip = (text: string) =>
  text.length > maxText
    ? `${text.slice(0, maxText)}\n… ${text.length - maxText} more characters were cut off.`
    : text;

type Filled<T> = { [K in keyof T]?: Exclude<T[K], null | undefined> };
/** Leaves out what is empty, zero, false or not known. */
export const filled = <T extends object>(fields: T) =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => (Array.isArray(value) ? value.length : value)),
  ) as Filled<T>;
const summaryOf = (details: string) =>
  /<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i
    .exec(details)?.[1]
    // An icon's alt text can be the only thing that says "failed".
    .replace(/<img\b[^>]*\balt="([^"]*)"[^>]*>/gi, " $1 ")
    .replace(/<[^>]*>|&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim() || "Details";
// Code comes first, so that markup quoted in it stays text.
const markup = /```[\s\S]*?```|`[^`\n]*`|(<!--[\s\S]*?-->)|(<details\b[^>]*>)|(<\/details\s*>)/gi;
/** Leaves out what a page would not show at first: comments in the source, and folded parts. */
function fold(text: string) {
  let short = "";
  let copied = 0;
  let depth = 0;
  let opened = 0;
  for (const match of text.matchAll(markup)) {
    const [part, comment, open, close] = match;
    const end = match.index + part.length;
    if (open && !depth++) opened = match.index;
    if (close && depth && !--depth) {
      const details = text.slice(opened, end);
      short += `${text.slice(copied, opened)}[Folded, ${details.length} characters: ${summaryOf(details)}]`;
      copied = end;
    } else if (comment && !depth) {
      short += text.slice(copied, match.index);
      copied = end;
    }
  }
  return (short + text.slice(copied)).replace(/\n{3,}/g, "\n\n").trim();
}
const names = (labels: { name: string }[]) => labels.map(({ name }) => name);

const pullRow = (item: PullRow) => ({
  number: item.number,
  title: item.title,
  state: item.state,
  author: item.author,
  updatedAt: item.updatedAt,
  ...filled({
    draft: item.draft,
    head: item.head,
    labels: names(item.labels),
    review: item.review,
    checks: item.checks,
    conflicts: item.conflicts,
    layer: item.layer,
    comments: item.comments,
    additions: item.additions,
    deletions: item.deletions,
  }),
});
export const pullPage = ({ repository, rows, total, next }: PullPage) => ({
  repository,
  ...filled({ total, next }),
  pulls: rows.map(pullRow),
});
const remark = ({ author, date, body }: PullComment) => ({ author, date, body: clip(body) });

/** Without `all`, passed checks and resolved threads are only counted, and folded text is left out. */
export function pullDetail(item: PullDetail, all = false) {
  const runs = all ? item.runs : item.runs.filter((run) => !successes.includes(run.state));
  const threads = all ? item.threads : item.threads.filter((thread) => !thread.resolved);
  return {
    ...pullRow(item),
    url: item.url,
    base: item.base,
    sha: item.sha,
    body: item.body,
    changedFiles: item.changedFiles,
    can: item.can,
    merge: filled(item.merge),
    ...filled({
      requested: item.requested,
      assignees: item.assignees,
      behind: item.behind,
      waitingRuns: item.waitingRuns,
      stack: item.stack,
      partial: item.partial,
      partialChecks: item.partialChecks,
    }),
    runs: runs.map(({ name, state, url, required }) => ({ name, state, ...filled({ url, required }) })),
    ...filled({
      passedRuns: item.runs.length - runs.length,
      resolvedThreads: item.threads.length - threads.length,
    }),
    threads: threads.map(({ id, path, side, line, comments, ...thread }) => ({
      ...{ id, path, side },
      ...filled({
        line,
        resolved: thread.resolved,
        outdated: thread.outdated,
        partial: thread.partial,
      }),
      comments: comments.map(remark),
    })),
    events: item.events
      // The review around line comments says nothing itself.
      .filter(({ body, state }) => body.trim() || (state && state !== "COMMENTED"))
      .map(({ body, ...event }) => ({
        ...filled({ state: event.state }),
        ...remark({ ...event, body: all ? body : fold(body) }),
      })),
  };
}

const issueRow = (item: IssueRow) => ({
  number: item.number,
  title: item.title,
  state: item.state,
  author: item.author,
  updatedAt: item.updatedAt,
  ...filled({
    key: item.key,
    stateReason: item.stateReason,
    labels: names(item.labels),
    assignees: item.assignees,
    comments: item.commentCount,
  }),
});
export const issuePage = ({ repository, rows, next }: IssuePage) => ({
  repository,
  ...filled({ next }),
  issues: rows.map(issueRow),
});
const reply = ({ author, createdAt, body, internal }: IssueComment) => ({
  ...{ author, createdAt },
  ...filled({ internal }),
  body: clip(body),
});
export const issueDetail = ({ comments, ...item }: IssueDetail) => ({
  ...issueRow(item),
  url: item.url,
  createdAt: item.createdAt,
  body: item.body,
  can: item.can,
  ...filled({
    status: item.status,
    pulls: item.pulls.map(({ number, title, url }) => ({ number, title, url })),
    olderComments: !!item.older,
  }),
  comments: comments.map(reply),
});
