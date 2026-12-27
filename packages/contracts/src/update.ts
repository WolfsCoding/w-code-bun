export type VersionChanges = {
  version: string;
  releasedAt?: string;
  commits: { hash: string; subject: string }[];
};

export type UpdateState = {
  /** The version that is running. */
  version: string;
  track?: "stable" | "nightly";
  installedTrack?: "stable" | "nightly";
  downloads?: string;
  phase: "idle" | "available" | "checking" | "downloading" | "ready" | "installing";
  /** The version being downloaded, or ready to install. */
  next?: string;
  changes?: VersionChanges[];
  downloadPercent?: number;
  /** When the last look for a release worked. */
  checkedAt?: number;
  error?: string;
  /** How many agents are working. An update waits for them. */
  running: number;
};
