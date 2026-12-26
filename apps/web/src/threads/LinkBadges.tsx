// Follows T3 Code's ThreadPullRequestBadgeControl and ThreadLinkedIssueBadgeControl.
import { Bug } from "@w-code/icons";
import type { Thread } from "@w-code/contracts";
import { issueName, type IssueRef } from "@w-code/issues/types";
import type { PullRef } from "@w-code/pulls/model";
import { Glyph } from "../pulls/Controls";

const others = (count: number) => (count > 1 ? " +" + (count - 1) : "");

/** What a thread is linked to, below its message box. */
export function LinkBadges({
  thread: { pullRequests: pulls = [], issues = [] },
  showPulls,
  showIssue,
}: {
  thread: Thread;
  /** Null shows the ones linked to the thread. */
  showPulls: (pull: PullRef | null) => void;
  showIssue: (issue: IssueRef) => void;
}) {
  const [pull] = pulls;
  const [issue] = issues;
  return (
    <>
      {pull && (
        <button
          className="th-link-badge"
          aria-label={`Pull request #${pull.number}: ${pull.title}`}
          data-tip
          onClick={() => showPulls(pulls.length > 1 ? null : pull)}
        >
          <Glyph item={pull} />#{pull.number}
          {others(pulls.length)}
        </button>
      )}
      {issue && (
        <button
          className="th-link-badge"
          aria-label={`Issue ${issueName(issue)}: ${issue.title}`}
          data-tip
          onClick={() => showIssue(issue)}
        >
          <Bug />
          {issueName(issue)}
          {others(issues.length)}
        </button>
      )}
    </>
  );
}
