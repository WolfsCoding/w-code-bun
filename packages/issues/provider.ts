import type {
  CommentPage,
  IssueDetail,
  IssueFilters,
  IssueLink,
  IssueOptions,
  IssuePage,
  IssueScope,
  IssueSource,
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
};
export type Trackers = {
  /** The tracker of a scope, or that of the checkout's origin. */
  provider(scope?: IssueScope): Promise<IssueProvider>;
  sources(): Promise<IssueSource[]>;
};
