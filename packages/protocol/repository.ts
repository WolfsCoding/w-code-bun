/** A Git repository in a project's folder. */
export type Repository = {
  /** Relative to the project's folder or worktree. Empty for the folder itself. */
  path: string;
  /** The workspace to call for this repository. */
  root: string;
  branch: string;
  /** How many files have uncommitted changes. */
  changes: number;
  /** Why Git could not read it. */
  problem?: string;
};
