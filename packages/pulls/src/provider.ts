import type { Workspace } from "@w-code/workspace";
import type {
  NewPull,
  PullAction,
  PullCommit,
  PullDetail,
  PullDraft,
  PullFile,
  PullFilters,
  PullLink,
  PullOptions,
  PullPage,
  PullReactions,
  PullRef,
  ViewedFiles,
} from "./model";

/** What a new pull request needs from the checkout. */
export type Branch = Pick<Workspace, "remoteBranches" | "comparison" | "push">;

/**
 * What the pull request pages need from the service that hosts a repository. Each one is bound to
 * the repository of a checkout's origin and refuses a `PullRef` of any other.
 *
 * The pages know no service by name. `PullDetail.service` is the name they show, and
 * `PullDetail.can` lists the writes they offer, so a provider leaves out what its service lacks
 * and what the signed-in user may not do.
 */
export type PullProvider = {
  scope: Omit<PullRef, "number">;
  list(filters: PullFilters, after: string | null): Promise<PullPage>;
  detail(ref: PullRef): Promise<PullDetail>;
  /** Only what a thread keeps of them. Those this repository does not have are left out. */
  links(refs: PullRef[]): Promise<PullLink[]>;
  /** Pages count from 1. A page with fewer than 30 files is the last one. */
  files(ref: PullRef, page: number, commit?: string): Promise<PullFile[]>;
  /** The oldest first. Left out where the files of a single commit cannot be read. */
  commits?(ref: PullRef): Promise<PullCommit[]>;
  viewed(ref: PullRef): Promise<ViewedFiles>;
  /** The reactions on the description and the comments with these IDs. */
  reactions(ref: PullRef, ids: string[]): Promise<PullReactions>;
  /**
   * Every write to an existing pull request. It runs only after the user asked for it, and when
   * the service refuses it throws the service's own reason, which the page shows. It answers with
   * the pull request it opened, if any.
   */
  act(ref: PullRef, action: PullAction, signal?: AbortSignal): Promise<PullRef | void>;
  /** The labels and people that match a search, or the first ones without one. */
  options(search: string): Promise<PullOptions>;
  /** What a pull request from the checked out branch would hold. Changes nothing. */
  draft(work: Branch, base?: string): Promise<PullDraft>;
  /** Pushes the branch and opens a pull request. */
  create(work: Branch, pull: NewPull): Promise<PullLink>;
  /** The end of the log of each check. Left out where the service gives none. */
  logs?(runs: PullDetail["runs"], lines: number): Promise<CheckLog[]>;
  /** Runs the failed jobs behind these checks again or, with `alone`, only the checks themselves. */
  rerun?(runs: PullDetail["runs"], alone: boolean): Promise<CheckRerun[]>;
};
/** `cut` counts the lines before the ones in `log`. Without a log, `note` says why. */
export type CheckLog = { name: string; log?: string; cut?: number; note?: string };
export type CheckRerun = { name: string; started: boolean; note?: string };
