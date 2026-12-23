/** Where a list of issues lives: a repository, a Linear team or a Jira project. */
export type IssueScope = {
  repository: string;
  /** The server that has it, such as `gitlab.com` or `linear.app/acme`. Left out for GitHub. */
  host?: string;
};
export type IssueRef = IssueScope & {
  number: number;
  /** What its tracker calls it, such as `ENG-12`. Left out where that is `#12`. */
  key?: string;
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
export type IssueComment = { id: string; author: string; createdAt: string; body: string; url: string };
export type CommentPage = { comments: IssueComment[]; older: string | null };
export type IssueDetail = IssueRow &
  CommentPage & {
    service: string;
    body: string;
    writable: boolean;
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
export type IssueAction =
  | { state: "OPEN" | "CLOSED" }
  | { title: string }
  | { body: string }
  | { comment: string }
  | { labels: IssueLabel[] }
  | { assignees: string[] };
export type IssueMethods = {
  /** Without a scope, the issues of the repository that origin names. */
  issueList: (filters: IssueFilters, after?: string | null, scope?: IssueScope) => IssuePage;
  issueDetail: (ref: IssueRef) => IssueDetail;
  issueComments: (ref: IssueRef, before: string) => CommentPage;
  issueOptions: (scope: IssueScope) => IssueOptions;
  issueAction: (ref: IssueRef, action: IssueAction) => IssueDetail;
  /** The Linear teams and Jira projects of the accounts the user signed in to. */
  issueSources: () => IssueSource[];
  createIssue: (scope: IssueScope, issue: NewIssue) => IssueLink;
};
export const issueScope = ({ repository, host }: IssueScope): IssueScope => ({
  repository,
  ...(host && { host }),
});
export const issueRef = (ref: IssueRef): IssueRef => ({
  ...issueScope(ref),
  number: ref.number,
  ...(ref.key && { key: ref.key }),
});
export const issueName = (ref: IssueRef) => ref.key ?? "#" + ref.number;
export const sameScope = (a: IssueScope, b: IssueScope) =>
  a.host === b.host && a.repository.toLowerCase() === b.repository.toLowerCase();
export const sameIssue = (a: IssueRef, b: IssueRef) => a.number === b.number && sameScope(a, b);
export const issueKey = (ref: IssueRef) =>
  [ref.host, ref.repository.toLowerCase(), ref.number].join("/");
