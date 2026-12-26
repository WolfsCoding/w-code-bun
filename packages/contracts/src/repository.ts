/** A Git repository of a project. */
export type Repository = {
  /**
   * Relative to the project's folder or worktree, and empty for that folder itself. A repository
   * the user added from elsewhere has its full path.
   */
  path: string;
  /** The workspace to call for this repository. */
  root: string;
  branch: string;
  /** How many files have uncommitted changes. */
  changes: number;
  /** Why Git could not read it. */
  problem?: string;
};
