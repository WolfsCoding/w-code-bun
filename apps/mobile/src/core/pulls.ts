import {
  rowStatus,
  stackThrough,
  type MergeMethod,
  type PullAction,
  type PullDetail,
  type PullRow,
} from "../../../../packages/pulls/model";

const words: Record<string, string> = {
  open: "Open",
  closed: "Closed",
  merged: "Merged",
  DRAFT: "Draft",
  CONFLICTING: "Conflicts",
  APPROVED: "Approved",
  CHANGES_REQUESTED: "Changes requested",
  REVIEW_REQUIRED: "Review required",
  COMMENTED: "Reviewed",
  SUCCESS: "Checks passed",
  FAILURE: "Checks failed",
  ERROR: "Checks errored",
  PENDING: "Checks pending",
  EXPECTED: "Checks expected",
};
/** The workbench's word for a state a service reports. */
export function wordOf(value: string) {
  const text = value.replaceAll("_", " ").toLowerCase();
  return words[value] ?? text[0]?.toUpperCase() + text.slice(1);
}
/** What a list says about a pull request: the one thing in its way, or its state. */
export const statusOf = (row: PullRow) => wordOf(rowStatus(row) ?? row.state);
export const isBad = (value: string) => /fail|error|conflict|changes requested|timed.out/i.test(value);

export const methodLabels: Record<MergeMethod, string> = {
  merge: "Create a merge commit",
  squash: "Squash and merge",
  rebase: "Rebase and merge",
};
/** With `ask`, the user confirms it first. */
export type Offer = {
  title: string;
  action: PullAction;
  ask?: { title: string; text: string; label: string; isDanger?: boolean };
};

/**
 * What the account can do with a pull request as it stands, in the workbench's words. Every way to
 * merge is an offer of its own.
 */
export function offersOf(pull: PullDetail): Offer[] {
  const { merge, service, number, base, head, sha, can, stack } = pull;
  const has = (kind: PullAction["kind"]) => can.includes(kind);
  // A queue picks the method itself, and takes any of those that are allowed.
  const order = merge.methods.toSorted(
    (a, b) => Number(b === merge.preferred) - Number(a === merge.preferred),
  );
  const methods = merge.queue ? order.slice(0, 1) : order;
  const refusal = merge.blocked ? `\n\n${service} may refuse this now. ${merge.blocked}` : "";
  const landing = stack ? stackThrough(stack, number) : [];
  const listed = landing.map((layer) => `#${layer.number} ${layer.title}`).join("\n");
  const heads = landing.flatMap((layer) => (layer.sha ? { number: layer.number, sha: layer.sha } : []));
  const offers: Offer[] = [];
  for (const method of methods) {
    if (stack && has("mergeStack") && heads.length === landing.length)
      offers.push({
        title: `Merge stack (${landing.length}): ${methodLabels[method]}`,
        action: { kind: "mergeStack", method, stack: stack.number, heads },
        ask: {
          title: `Merge ${landing.length === 1 ? "#" + number : landing.length + " pull requests"} into ${stack.base}?`,
          text: listed + "\n\n" + methodLabels[method] + "." + refusal,
          label: "Merge stack",
        },
      });
    else if (!stack && has("merge"))
      offers.push({
        title: merge.queue ? "Merge when ready" : methodLabels[method],
        action: { kind: "merge", method, sha },
        ask: {
          title: merge.queue ? `Add #${number} to the merge queue?` : `Merge #${number}?`,
          text:
            (merge.queue
              ? `${service} merges ${head} into ${base} when it reaches the front of the queue.`
              : `${methodLabels[method]}: ${head} into ${base}.`) + refusal,
          label: merge.queue ? "Add to queue" : "Merge",
        },
      });
  }
  if (has("autoMerge"))
    for (const method of methods)
      offers.push({
        title: "Turn on auto-merge" + (merge.queue ? "" : ": " + methodLabels[method]),
        action: { kind: "autoMerge", method, sha },
        ask: {
          title: `Turn on auto-merge for #${number}?`,
          text: `${stack ? listed + "\n\n" : ""}${service} merges ${stack ? "these" : head} into ${stack?.base ?? base} by itself once every requirement is met.`,
          label: "Turn on auto-merge",
        },
      });
  const waiting = merge.waiting === "queue" ? "Leave the queue" : "Turn off auto-merge";
  if (has("cancelAutoMerge")) offers.push({ title: waiting, action: { kind: "cancelAutoMerge" } });
  if (has("ready")) offers.push({ title: "Ready for review", action: { kind: "ready" } });
  if (has("reopen")) offers.push({ title: "Reopen", action: { kind: "reopen" } });
  if (has("draft")) offers.push({ title: "Convert to draft", action: { kind: "draft" } });
  if (has("close"))
    offers.push({
      title: "Close pull request…",
      action: { kind: "close" },
      ask: {
        title: `Close #${number}?`,
        text: "It closes without merging. Its branch stays, and you can reopen it.",
        label: "Close pull request",
        isDanger: true,
      },
    });
  return offers;
}

/** Comments, reviews and conversations on lines together, the oldest first. */
export function activityOf({ events, threads }: PullDetail) {
  return [
    // GitHub wraps line comments in a review without a text. The conversations stand for it.
    ...events
      .filter((event) => event.body || event.state !== "COMMENTED")
      .map((event) => ({ id: event.id, date: event.date, event, thread: undefined })),
    ...threads.map((thread) => ({
      id: thread.id,
      date: thread.comments.at(-1)?.date ?? "",
      event: undefined,
      thread,
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));
}
