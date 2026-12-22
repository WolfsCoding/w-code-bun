import type { SearchOptions, SearchResults } from "./search";
import type { IssueLink, IssueMethods, IssuePreferences } from "../issues/types";
import type { StoredPreferences, Scope, PreferencePatch } from "../preferences";
import type { Access, RunAccess, Provider, AgentEvent, AgentReply, ToolStep } from "../agents";
import type { PullDetail, PullFile, PullFilters, PullLink, PullPage, PullRef } from "../pulls/model";
export type { Access, RunAccess, Provider, AgentEvent };
export type Attachment = { name: string; text?: string; image?: string };
export type FollowUp = { id: string; text: string; attachments?: Attachment[]; plan?: boolean };
export type ProviderStatus = "running" | "done" | "reasoning";
export type Message = {
  stoppedByUser?: boolean;
  providerStatuses?: ProviderStatus[];
  role: "user" | "assistant" | "error";
  text: string;
  turnId?: string;
  createdAt?: number;
  finishedAt?: number;
  steps?: ToolStep[];
  /** Distinct steps first seen before the last answer began, including preparation. */
  answerStepIndex?: number;
  /** Progress messages and earlier answers, anchored before the next distinct tool. */
  workMessages?: { stepIndex: number; text: string; commentary?: true }[];
  /** Work messages preceding the answer when later commentary shares its step index. */
  answerWorkIndex?: number;
  files?: string[];
  plan?: boolean;
  usage?: { input: number; output: number };
};
export type Thread = {
  issues?: IssueLink[];
  pullRequests?: PullLink[];
  id: string;
  title: string;
  provider: Provider;
  model: string;
  effort?: "low" | "medium" | "high";
  access: Access;
  sessionId?: string;
  /** Set by a rewind. The next Claude request resumes the session after this assistant message. */
  resumeSessionAt?: string;
  parent?: string;
  settled: boolean;
  pinned: boolean;
  createdAt?: number;
  settledAt?: number;
  /** The value of updated when inactivity settled this thread. Reopening it then sticks. */
  autoSettled?: number;
  /** Side panel width in pixels, while threads keep their own. */
  panelWidth?: number;
  archivedAt?: number;
  snoozedUntil?: number;
  unread?: boolean;
  order?: number;
  updated: number;
  messages: Message[];
  tabs: string[];
  preview?: string;
  editorGroups?: import("../editor/groups").EditorGroup[];
  activeGroup?: string;
  active: string;
  draft: string;
  attachments?: Attachment[];
  queue?: FollowUp[];
  queueHeld?: boolean;
  plan?: boolean;
};
/** The stylesheet a look builds on. Library themes add a palette on top. */
export type Theme = "dark" | "light" | "midnight";
export type State = {
  findOptions?: Partial<import("../editor/search").FindOptions>;
  issuePreferences?: IssuePreferences;
  threadbar?: {
    folders?: boolean;
    sort?: "updated_at" | "created_at";
    expanded?: Record<string, boolean>;
  };
  pullViews?: { name: string; filters: PullFilters }[];
  local?: import("../extensions").LocalExtension[];
  recovery?: Record<string, { text: string; saved: string; version: string }>;
  threads: Thread[];
  current: string;
  installed: string[];
  theme: Theme;
  fontSize: number;
  wordWrap: boolean;
};
export type Entry = { name: string; path: string; directory: boolean };
export type GitScope = "staged" | "unstaged";
export type GitEntry = {
  path: string;
  status: string;
  from?: string;
  unavailable?: string;
  deleted?: boolean;
};
export type Repo = {
  branch: string;
  changes: { path: string; status: string }[];
  checkout?: {
    revision: string;
    head: string;
    ahead: number;
    behind: number;
    readOnly?: string;
    staged: GitEntry[];
    unstaged: GitEntry[];
  };
};
/** Installed versions, and the GitHub login. Never a token. */
export type SourceControlStatus = { git?: string; gh?: string; account?: string };
export type CommitOptions = {
  author?: string;
  signOff?: boolean;
  whitespace?: boolean;
  todos?: boolean;
};
export type GitAction = { revision: string } & (
  | { kind: "stage" | "unstage"; paths: string[] }
  | { kind: "stageHunk" | "unstageHunk"; path: string; hunk: number; hunkId: string }
  | { kind: "stageLines" | "unstageLines"; path: string; hunk: number; hunkId: string; lines: number[] }
  | {
      kind: "stageLines" | "unstageLines";
      path: string;
      hunks: { hunk: number; hunkId: string; lines: number[] }[];
    }
  | { kind: "commit"; message: string; options: CommitOptions }
);
export type ExplorerEntry = Entry & { ignored?: boolean };
export type ExplorerOperation =
  | { kind: "mkdir"; path: string }
  | { kind: "rename"; path: string; to: string; directory: boolean }
  | { kind: "delete"; path: string; directory: boolean };
export type Match = { path: string; line: number; text: string };
export type RecentProject = {
  root: string;
  name: string;
  count: number;
  createdAt?: number;
  updatedAt?: number;
};
export type Worktree = {
  status: "Clean" | "Modified" | "Missing" | "Locked" | "Unavailable";
  link?: "From this thread" | "Source checkout";
  path: string;
  branch: string;
  head: string;
  current: boolean;
  locked: boolean;
  unavailable: boolean;
};
export type WorktreeCatalog = {
  trees: Worktree[];
  bases: { ref: string; commit: string }[];
  context?: { thread: string; text: string };
};
export type WorktreeRequest =
  | { kind: "open"; path: string }
  | {
      kind: "create";
      branch: string;
      ref: string;
      commit: string;
      context?: WorktreeCatalog["context"];
    };
export type ActiveTurn = Pick<TurnSummary, "id" | "access" | "provider" | "userText" | "started"> & {
  thread: string;
};
export type Info = {
  activeTurns?: ActiveTurn[];
  worktrees?: boolean;
  worktreeDraft?: string;
  terminalProfiles?: import("./terminal").TerminalProfile[];
  preferences?: StoredPreferences;
  newThread?: boolean;
  root: string;
  name: string;
  providers: Record<Provider, boolean>;
  windows: boolean;
  desktop: boolean;
  state: State | null;
};
export type Job = Pick<
  Thread,
  "id" | "provider" | "model" | "effort" | "sessionId" | "resumeSessionAt"
> & {
  access: RunAccess;
  prompt: string;
  userText?: string;
  prepareWorkspace?: boolean;
  turnId?: string;
  images?: string[];
};
export type WireEvent =
  | AgentEvent
  | {
      type: "error" | "end";
      value: string;
      startedAt?: number;
      finishedAt?: number;
      stoppedByUser?: boolean;
      /** The provider recorded a message of its own in this turn, so its session has moved past an earlier rewind point. */
      messageRecorded?: boolean;
    };
export type TurnSummary = {
  id: string;
  started: number;
  provider: Provider;
  access: RunAccess;
  userText: string;
  status: "running" | "completed" | "interrupted" | "failed" | "rolled_back";
  coverage: string;
};
export type TurnEvent = { sequence: number; time: number; event: WireEvent };
export type TurnChange = {
  path: string;
  /** Ordinary POSIX permission bits for a file absent on one side of the change. */
  createMode?: number | null;
  restored?: boolean;
  /** A restore was started but its final ownership mark is still outstanding. */
  pendingRestore?: boolean;
  before: string | null;
  after: string | null;
  version: string | null;
};
export type Methods = IssueMethods & {
  turns: (thread: string) => TurnSummary[];
  turnEvents: (thread: string, turn: string, afterSequence?: number) => TurnEvent[];
  turnChanges: (thread: string, turn: string) => TurnChange[];
  previewCheckpoint: (
    thread: string,
    turn: string,
    path: string | null,
    target: "before" | "after",
  ) => string[];
  forgetPendingRestore: (thread: string, turn: string, path: string) => boolean;
  restoreCheckpoint: (
    thread: string,
    turn: string,
    path: string | null,
    target: "before" | "after",
    expected?: string[],
    expectedPending?: string[],
  ) => boolean;
  /**
   * Removes a turn and every later turn from the conversation. `expected` holds the turns
   * the user reviewed, oldest first, and the provider session the thread would keep.
   */
  rewindThread: (
    thread: string,
    turn: string,
    restoreFiles: boolean,
    expected?: { turns: string[]; sessionId?: string },
  ) => { removed: string[]; resumeSessionAt?: string };
  connect: (
    action: import("../connect/types").ConnectAction,
  ) => import("../connect/types").ConnectSnapshot;
  preferences: (...args: [] | [scope: Scope, patch: PreferencePatch]) => StoredPreferences;
  recentProjects: () => RecentProject[];
  openRecent: (root: string, newThread: boolean) => boolean;
  init: () => Info;
  models: (provider: Provider) => import("../agents/catalog").Model[];
  persist: (state: State) => boolean;
  list: (path: string) => Entry[];
  explore: (path: string) => ExplorerEntry[];
  findPaths: (query: string) => { entries: ExplorerEntry[]; truncated: boolean };
  files: () => { paths: string[]; truncated: boolean };
  changeEntry: (operation: ExplorerOperation) => boolean;
  revealEntry: (path: string) => boolean;
  read: (path: string) => { text: string; version: string };
  save: (path: string, text: string, version: string | null) => { version: string };
  search: (query: string) => Match[];
  searchContents: (options: SearchOptions) => SearchResults;
  git: () => Repo;
  worktrees: (thread?: string) => WorktreeCatalog;
  openWorktree: (request: WorktreeRequest) => { url?: string };
  diff: (path: string, scope?: GitScope, from?: string | null) => string;
  indexIndentation: (path: string) => { label: string; tabSize: number } | null;
  gitAction: (action: GitAction) => boolean;
  pulls: (filters: PullFilters, after: string | null) => PullPage;
  pull: (ref: PullRef) => PullDetail;
  pullFiles: (ref: PullRef, page: number) => PullFile[];
  /** Drops the saved turns and checkpoints of a deleted thread. */
  forgetThread: (id: string) => boolean;
  checkProviders: () => Info["providers"];
  sourceControl: () => SourceControlStatus;
  fetchRemote: () => Repo;
  windowTitle: (title: string) => boolean;
  open: (target: "workspace" | "frontend" | "builtin") => boolean;
  respond: (id: string, requestId: string, reply: AgentReply) => boolean;
  cancel: (id: string) => boolean;
};
