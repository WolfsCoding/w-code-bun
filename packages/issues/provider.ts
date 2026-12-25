import type {
  CommentPage,
  IssueDetail,
  IssueFilters,
  IssueLink,
  IssueOptions,
  IssuePage,
  IssueScope,
  IssueSource,
  IssueStatus,
  NewIssue,
} from "./types";

/**
 * What the Issues page needs from a tracker, bound to one repository, team or project. The page
 * knows no service by name: it shows `IssuePage.service`, and offers a new issue when
 * `IssuePage.creates` says so.
 */
export type IssueProvider = {
  scope: IssueScope;
  list(filters: IssueFilters, after: string | null): Promise<IssuePage>;
  detail(number: number): Promise<IssueDetail>;
  /** Comments older than the ones shown. `before` is the `older` of the last answer. */
  comments(number: number, before: string): Promise<CommentPage>;
  options(): Promise<IssueOptions>;
  create(issue: NewIssue): Promise<IssueLink>;
  /**
   * Every write to an existing issue. It runs only after the user asked for it, and when the
   * tracker refuses it throws the tracker's own reason, which the page shows.
   */
  change(number: number, change: IssueChange): Promise<void>;
};
/** An `IssueAction` that was checked against the issue as it is now. Lists are complete. */
export type IssueChange =
  | { title: string }
  | { body: string }
  | { status: IssueStatus }
  | { comment: string; internal: boolean }
  | { labels: string[] }
  | { assignees: string[] };
export type Trackers = {
  /** The tracker of a scope, or that of the checkout's origin. */
  provider(scope?: IssueScope): Promise<IssueProvider>;
  sources(): Promise<IssueSource[]>;
};
