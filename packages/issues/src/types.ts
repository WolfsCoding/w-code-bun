/** Where a list of issues lives: a repository, a Linear team or a Jira project. */
export type IssueScope = {
  repository: string;
  /** The server that has it, such as `gitlab.com` or `linear.app/acme`. Left out for GitHub. */
  host?: string;
  /** Additional tracker login on the same site. */
  account?: string;
};
export type IssueRef = IssueScope & {
  number: number;
  /** What its tracker calls it, such as `ENG-12`. Left out where that is `#12`. */
  key?: string;
  /** The W Code project whose origin and sign-in reach it. The host does not need it. */
  project?: string;
};
/** A Linear team or Jira project the user can show in place of the repository's own issues. */
export type IssueSource = IssueScope & { service: string; name: string };
export type NewIssue = { title: string; body: string; labels: string[] };
export type IssueLink = IssueRef & { title: string; url: string };
export type IssueLabel = { name: string; color: string };
export type IssueFilters = {
  status: "open" | "closed" | "all";
  who: "all" | "assigned" | "authored" | "mentioned";
  order: "updated" | "created";
  q: string;
  labels: string[];
  assignee: string;
};
export const defaultFilters: IssueFilters = {
  status: "open",
  who: "all",
  order: "updated",
  q: "",
  labels: [],
  assignee: "",
};
export type IssuePreferences = {
  filters: IssueFilters;
  views: { name: string; filters: IssueFilters }[];
  width?: number;
  /** The team or project a W Code project shows instead of its repository's issues. */
  sources?: Record<string, IssueSource | undefined>;
  /** Lists the issues of every project instead of the selected one's. */
  everywhere?: boolean;
};

export type IssueRow = IssueLink & {
  state: "OPEN" | "CLOSED";
  stateReason: string | null;
  author: string;
  createdAt: string;
  closedAt: string | null;
  updatedAt: string;
  labels: IssueLabel[];
  assignees: string[];
  commentCount: number;
};
export type IssuePage = IssueScope & {
  /** The name of the service, such as "GitHub". */
  service: string;
  /** Whether a new issue can be opened from here. */
  creates: boolean;
  rows: IssueRow[];
  next: string | null;
};
export type IssueComment = {
  id: string;
  author: string;
  createdAt: string;
  body: string;
  url: string;
  /** A note that the customer of a service desk does not see. */
  internal?: boolean;
};
export type CommentPage = { comments: IssueComment[]; older: string | null };
/** A move an issue can make, such as "Close issue", or the state it goes to where a tracker has more. */
export type IssueStatus = Pick<IssueRow, "state" | "stateReason"> & { id: string; name: string };
export type IssueDetail = IssueRow &
  CommentPage & {
    service: string;
    body: string;
    /** The writes this account can ask for as the issue stands now. */
    can: IssueAction["kind"][];
    /** The tracker's own name for the state it is in. */
    status: string;
    /** Where it can be moved from there. */
    statuses: IssueStatus[];
    /** It takes one assignee at most, so a new one replaces the other. */
    oneAssignee?: boolean;
    /** Why its description cannot be rewritten here without losing something. */
    bodyLocked?: string;
    /** Its comments are internal notes, unless one is meant for the customer. */
    serviceDesk?: boolean;
    pulls: IssueLink[];
    events: { id: string; createdAt: string; actor: string; text: string }[];
    reactions: { content: string; count: number }[];
  };
export type IssueOptions = {
  labels: IssueLabel[];
  assignees: string[];
  moreLabels: boolean;
  moreAssignees: boolean;
};
/** A write to an existing issue. */
export type IssueAction =
  | { kind: "status"; status: string }
  /** `from` is the text the edit started from. It is refused when that is no longer the text. */
  | { kind: "edit"; field: "title" | "body"; text: string; from: string }
  | { kind: "comment"; body: string; toCustomer?: boolean }
  | { kind: "labels" | "assignees"; add: string[]; remove: string[] };
export type IssueMethods = {
  /** Without a scope, the issues of the repository that origin names. */
  issueList: (filters: IssueFilters, after?: string | null, scope?: IssueScope) => IssuePage;
  issueDetail: (ref: IssueRef) => IssueDetail;
  issueComments: (ref: IssueRef, before: string) => CommentPage;
  issueOptions: (scope: IssueScope) => IssueOptions;
  /** Only says that it worked. Read the issue again to see it. */
  issueAction: (ref: IssueRef, action: IssueAction) => null;
  /** The Linear teams and Jira projects of the accounts the user signed in to. */
  issueSources: () => IssueSource[];
  createIssue: (scope: IssueScope, issue: NewIssue) => IssueLink;
};
export const issueScope = ({ repository, host, account }: IssueScope): IssueScope => ({
  repository,
  ...(host && { host }),
  ...(account && { account }),
});
export const issueRef = (ref: IssueRef): IssueRef => ({
  ...issueScope(ref),
  number: ref.number,
  ...(ref.key && { key: ref.key }),
  ...(ref.project && { project: ref.project }),
});
export const issueName = (ref: IssueRef) => ref.key ?? "#" + ref.number;
export const sameScope = (a: IssueScope, b: IssueScope) =>
  a.account === b.account &&
  a.host === b.host &&
  a.repository.toLowerCase() === b.repository.toLowerCase();
export const sameIssue = (a: IssueRef, b: IssueRef) => a.number === b.number && sameScope(a, b);
export const issueKey = (ref: IssueRef) =>
  [ref.host, ...(ref.account ? [ref.account] : []), ref.repository.toLowerCase(), ref.number].join("/");
