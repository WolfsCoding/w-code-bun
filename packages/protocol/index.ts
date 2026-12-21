import type { Access, Provider, AgentEvent } from "../agents";
import type { SearchOptions, SearchResults } from "./search";
import type { IssueLink, IssueMethods, IssuePreferences } from "../issues/types";
import type { StoredPreferences, Scope, PreferencePatch } from "../preferences";
export type { Access, Provider, AgentEvent };
export type Message = { role: "user" | "assistant" | "error"; text: string; turnId?: string };
export type Thread = {
  issues?: IssueLink[];
  id: string;
  title: string;
  provider: Provider;
  model: string;
  effort?: "low" | "medium" | "high";
  access: Access;
  sessionId?: string;
  parent?: string;
  settled: boolean;
  pinned: boolean;
  createdAt?: number;
  settledAt?: number;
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
};
export type Theme = "dark" | "light" | "midnight";
export type State = {
  issuePreferences?: IssuePreferences;
  threadbar?: {
    folders?: boolean;
    sort?: "updated_at" | "created_at";
    expanded?: Record<string, boolean>;
  };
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
export type CommitOptions = {
  author?: string;
  signOff?: boolean;
  whitespace?: boolean;
  todos?: boolean;
};
export type GitAction = { revision: string } & (
  | { kind: "stage" | "unstage"; paths: string[] }
  | { kind: "commit"; message: string; options: CommitOptions }
);
export type ExplorerEntry = Entry & { ignored?: boolean };
export type ExplorerOperation =
  | { kind: "mkdir"; path: string }
  | { kind: "rename"; path: string; to: string; directory: boolean }
  | { kind: "delete"; path: string; directory: boolean };
export type Match = { path: string; line: number; text: string };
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
export type Info = {
  worktrees?: boolean;
  worktreeDraft?: string;
  terminalProfiles?: import("./terminal").TerminalProfile[];
  preferences?: StoredPreferences;
  root: string;
  name: string;
  providers: Record<Provider, boolean>;
  windows: boolean;
  desktop: boolean;
  state: State | null;
};
export type Job = Pick<Thread, "id" | "provider" | "model" | "effort" | "access" | "sessionId"> & {
  prompt: string;
  turnId?: string;
  userText?: string;
};
export type WireEvent = AgentEvent | { type: "error" | "end"; value: string };
export type TurnSummary = {
  id: string;
  started: number;
  provider: Provider;
  access: Access;
  userText: string;
  status: "running" | "completed" | "interrupted" | "failed";
  coverage: string;
};
export type TurnEvent = { sequence: number; time: number; event: WireEvent };
export type TurnChange = {
  path: string;
  before: string | null;
  after: string | null;
  version: string | null;
};
export type Methods = IssueMethods & {
  turns: (thread: string) => TurnSummary[];
  turnEvents: (thread: string, turn: string, afterSequence?: number) => TurnEvent[];
  turnChanges: (thread: string, turn: string) => TurnChange[];
  restoreFile: (thread: string, turn: string, path: string) => { version: string };
  connect: (
    action: import("../connect/types").ConnectAction,
  ) => import("../connect/types").ConnectSnapshot;
  preferences: (...args: [] | [scope: Scope, patch: PreferencePatch]) => StoredPreferences;
  init: () => Info;
  persist: (state: State) => boolean;
  list: (path: string) => Entry[];
  explore: (path: string) => ExplorerEntry[];
  findPaths: (query: string) => { entries: ExplorerEntry[]; truncated: boolean };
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
  gitAction: (action: GitAction) => boolean;
  open: (target: "workspace" | "frontend" | "builtin") => boolean;
  cancel: (id: string) => boolean;
};
