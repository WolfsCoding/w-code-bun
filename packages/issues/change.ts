import type { IssueChange } from "./provider";
import type { IssueAction, IssueDetail } from "./types";

const names = (picked: unknown): picked is string[] =>
  Array.isArray(picked) &&
  picked.length <= 100 &&
  picked.every((name) => typeof name === "string" && !!name.trim() && name.length <= 256);

/** What an action means for the issue as it is now. Throws when it may not or no longer apply. */
export function changeOf(issue: IssueDetail, action: IssueAction): IssueChange {
  const { service } = issue;
  if (!issue.can.includes(action?.kind))
    throw Error(`${service} does not let you change this here. Refresh the issue to see what you can.`);
  switch (action.kind) {
    case "status": {
      const status = issue.statuses.find(({ id }) => id === action.status);
      if (!status)
        throw Error(`This issue is now "${issue.status}" and cannot move there. Refresh and try again.`);
      return { status };
    }
    case "edit": {
      const { field, text, from } = action;
      if ((field !== "title" && field !== "body") || typeof text !== "string")
        throw Error("Invalid edit.");
      if (issue[field] !== from)
        throw Error(
          `The ${field === "title" ? "title" : "description"} changed on ${service} since you opened it. Copy your text, refresh and edit again.`,
        );
      if (field === "title") {
        const title = text.trim();
        if (!title) throw Error("Enter a title.");
        if (title.length > 255 || /[\r\n]/.test(title)) throw Error("Enter a shorter title.");
        return { title };
      }
      if (issue.bodyLocked) throw Error(issue.bodyLocked);
      if (text.length > 65536) throw Error("The description is too long.");
      return { body: text };
    }
    case "comment": {
      if (typeof action.body !== "string" || !action.body.trim()) throw Error("Write a comment first.");
      if (action.body.length > 65536) throw Error("The comment is too long.");
      return { comment: action.body.trim(), internal: !!issue.serviceDesk && !action.toCustomer };
    }
    case "labels":
    case "assignees": {
      const { kind, add, remove } = action;
      if (!names(add) || !names(remove)) throw Error("Invalid selection.");
      const now = kind === "labels" ? issue.labels.map(({ name }) => name) : issue.assignees;
      const next = [...new Set([...now.filter((name) => !remove.includes(name)), ...add])];
      if (kind === "labels") return { labels: next };
      if (issue.oneAssignee && next.length > 1)
        throw Error(`An issue on ${service} has one assignee at most. Refresh and try again.`);
      return { assignees: next };
    }
  }
}
