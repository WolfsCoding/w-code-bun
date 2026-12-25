import { changeOf } from "./change";
import type { IssueProvider, Trackers } from "./provider";
import {
  issueScope,
  sameScope,
  type IssueFilters,
  type IssueMethods,
  type IssueRef,
  type IssueScope,
  type NewIssue,
} from "./types";

const line = (text: unknown, limit = 200) =>
  typeof text === "string" && text.length <= limit && !/[\r\n]/.test(text);

function checkFilters({ q, status, who, order, labels, assignee }: IssueFilters) {
  if (
    !["all", "assigned", "authored", "mentioned"].includes(who) ||
    !["open", "closed", "all"].includes(status) ||
    !["created", "updated"].includes(order) ||
    !Array.isArray(labels) ||
    labels.length > 20 ||
    ![q, assignee, ...labels].every((text) => line(text))
  )
    throw Error("Invalid issue filters.");
}
function checkCursor(cursor: unknown) {
  if (typeof cursor !== "string" || cursor.length > 4096) throw Error("Invalid issue page.");
  return cursor;
}
function checkScope(scope: IssueScope) {
  if (
    !scope ||
    !line(scope.repository) ||
    !(scope.host === undefined || (line(scope.host) && scope.host !== ""))
  )
    throw Error("Invalid issue repository.");
  return issueScope(scope);
}
function checkNew({ title, body, labels }: NewIssue): NewIssue {
  if (
    !line(title, 255) ||
    typeof body !== "string" ||
    body.length > 65536 ||
    !Array.isArray(labels) ||
    labels.length > 20 ||
    !labels.every((label) => line(label))
  )
    throw Error("Invalid issue.");
  if (!title.trim()) throw Error("Enter a title.");
  return { title: title.trim(), body: body.trim(), labels };
}

type Handlers = {
  [K in keyof IssueMethods]: (
    ...args: Parameters<IssueMethods[K]>
  ) => Promise<ReturnType<IssueMethods[K]>>;
};
export function issueMethods({ provider, sources }: Trackers): Handlers {
  async function bound(scope: IssueScope): Promise<IssueProvider> {
    const found = await provider(checkScope(scope));
    if (!sameScope(found.scope, scope)) throw Error("This issue belongs to another repository.");
    return found;
  }
  function open(ref: IssueRef) {
    if (!Number.isSafeInteger(ref?.number) || ref.number < 1) throw Error("Invalid issue number.");
    return bound(ref);
  }
  return {
    async issueList(filters, after, scope) {
      checkFilters(filters);
      const cursor = after == null ? null : checkCursor(after);
      return (await (scope ? bound(scope) : provider())).list(filters, cursor);
    },
    issueDetail: async (ref) => (await open(ref)).detail(ref.number),
    issueComments: async (ref, before) => (await open(ref)).comments(ref.number, checkCursor(before)),
    issueOptions: async (scope) => (await bound(scope)).options(),
    issueSources: async () => sources(),
    createIssue: async (scope, issue) => (await bound(scope)).create(checkNew(issue)),
    async issueAction(ref, action) {
      const provider = await open(ref);
      // Read first, so that a write starts from what the issue is now and never reaches another one.
      const issue = await provider.detail(ref.number);
      await provider.change(ref.number, changeOf(issue, action));
      return null;
    },
  };
}
