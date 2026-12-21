export type IssueRef = { repository: string; number: number };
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
export type IssuePage = { repository: string; rows: IssueRow[]; next: string | null };
export type IssueComment = { id: string; author: string; createdAt: string; body: string; url: string };
export type CommentPage = { comments: IssueComment[]; older: string | null };
export type IssueDetail = IssueRow &
  CommentPage & {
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
  issueList: (filters: IssueFilters, after?: string) => IssuePage;
  issueDetail: (ref: IssueRef) => IssueDetail;
  issueComments: (ref: IssueRef, before: string) => CommentPage;
  issueOptions: (repository: string) => IssueOptions;
  issueAction: (ref: IssueRef, action: IssueAction) => IssueDetail;
};
