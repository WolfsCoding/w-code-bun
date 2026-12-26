import type { IssueDetail, IssueRef } from "@w-code/issues/types";
import type { PullDetail, PullRef } from "@w-code/pulls/model";
import { findMentions, type FoundMention, type Mention } from "@w-code/contracts/mentions";

type Reference = Extract<Mention, { kind: "pull" | "issue" }>;
export type ReadReference = {
  pull: (ref: PullRef) => Promise<PullDetail>;
  issue: (ref: IssueRef) => Promise<IssueDetail>;
};
const maxReferences = 10;
const waitFor = 15000;

const cut = (text: string, limit: number) =>
  text.length > limit ? text.slice(0, limit).toWellFormed() + "\n[…]" : text;
const talk = (entries: { author: string; body: string; location?: string }[]) =>
  entries
    .filter((entry) => entry.body.trim())
    .slice(0, 8)
    .map(
      ({ author, body, location }) => `${author}${location ? ` on ${location}` : ""}: ${cut(body, 800)}`,
    )
    .join("\n\n");

function pullText(pull: PullDetail) {
  const onLines = pull.threads.flatMap(({ path, line, comments }) =>
    comments.map((comment) => ({ ...comment, location: line ? `${path}:${line}` : path })),
  );
  const comments = talk(
    [...pull.events, ...onLines].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)),
  );
  return [
    `Pull request #${pull.number} ${JSON.stringify(pull.title)} (${pull.url})`,
    `${pull.draft ? "draft" : pull.state}, by ${pull.author}, branch \`${pull.head}\` into \`${pull.base}\`, ` +
      `${pull.changedFiles} files changed, +${pull.additions} -${pull.deletions}` +
      (pull.checks ? `, checks ${pull.checks.toLowerCase()}` : "") +
      (pull.review ? `, review ${pull.review.toLowerCase().replaceAll("_", " ")}` : ""),
    "",
    cut(pull.body.trim(), 8000) || "It has no description.",
    ...(comments ? ["", "Latest comments, newest first:", comments] : []),
    "",
    `\`gh pr diff ${pull.number}\` prints its changes.`,
  ].join("\n");
}
function issueText(issue: IssueDetail) {
  const comments = talk(issue.comments.toReversed());
  return [
    `Issue #${issue.number} ${JSON.stringify(issue.title)} (${issue.url})`,
    `${issue.state.toLowerCase()}, by ${issue.author}` +
      (issue.labels.length ? `, labels: ${issue.labels.map((label) => label.name).join(", ")}` : "") +
      (issue.assignees.length ? `, assigned to ${issue.assignees.join(", ")}` : ""),
    "",
    cut(issue.body.trim(), 8000) || "It has no description.",
    ...(comments ? ["", "Latest comments, newest first:", comments] : []),
  ].join("\n");
}

/** The pull requests and issues a message mentions, each once. */
function referencesIn(text: string) {
  const found = new Map<string, FoundMention & { mention: Reference }>();
  for (const item of findMentions(text)) {
    const { mention } = item;
    if (mention.kind === "pull" || mention.kind === "issue")
      found.set(JSON.stringify(mention), { ...item, mention });
  }
  return [...found.values()].slice(0, maxReferences);
}

/**
 * Looks up the pull requests and issues a message mentions, for the end of the prompt. One that
 * cannot be read never holds the message back: the agent gets its link and the reason instead.
 */
export async function readReferences(
  text: string,
  read: ReadReference,
  signal: AbortSignal,
  report: (label: string, status: "running" | "completed" | "failed", problem?: string) => void,
) {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(waitFor)]);
  const stopped = new Promise<never>((_, reject) => {
    const fail = () => reject(Error("GitHub did not answer in time."));
    if (stop.aborted) fail();
    else stop.addEventListener("abort", fail, { once: true });
  });
  stopped.catch(() => {});
  const texts = await Promise.all(
    referencesIn(text).map(async ({ mention, label }) => {
      report(label, "running");
      try {
        const result = await Promise.race([
          mention.kind === "pull"
            ? read.pull(mention).then(pullText)
            : read.issue(mention).then(issueText),
          stopped,
        ]);
        report(label, "completed");
        return result;
      } catch (error) {
        const problem = error instanceof Error ? error.message : String(error);
        report(label, "failed", problem);
        return `${label} could not be looked up (${problem}). Only its link is known.`;
      }
    }),
  );
  signal.throwIfAborted();
  return texts.map((item) => "\n\n" + item).join("");
}
