import type { IssueAction, IssueDetail, IssueRef } from "../../../../packages/issues/types";
import type { Session } from "./session";

/*
 * What can be written to an issue. A computer that cannot write to trackers yet sends no `can`, and
 * the phone then offers nothing. The host checks every write again.
 */
export type IssueMove = { id: string; name: string };
type Writable = { can?: string[]; status?: string; statuses?: IssueMove[] };
type Write = Extract<IssueAction, { kind: "status" | "comment" }>;

export function writesOf(issue: Omit<IssueDetail, keyof Writable> & Writable) {
  const can = (kind: string) => !!issue.can?.includes(kind);
  return {
    status: issue.status ?? (issue.state === "OPEN" ? "Open" : "Closed"),
    canComment: can("comment"),
    moves: can("status") ? (issue.statuses ?? []) : [],
  };
}
export const writeIssue = (session: Session, root: string, ref: IssueRef, write: Write) =>
  session.callIn(root, "issueAction", ref, write);
