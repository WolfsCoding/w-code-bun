import type { LeftCommands } from "./background";
import type { SearchOptions, SearchResults } from "./search";
import type { SourceReply, SourceRequest } from "./sourceFiles";
import type { Project, ProjectAction, ProjectConfig, ProjectIcon, ProjectPatch } from "./project";
import type { OpenTarget, Place } from "./open";
import type { Repository } from "./repository";
import type {
  CleanupReport,
  RemovedWorktree,
  ThreadStart,
  WorktreeLoss,
  WorktreeRemoval,
  WorktreeStart,
} from "./worktree";
import type {
  IssueFilters,
  IssueLink,
  IssueMethods,
  IssuePage,
  IssuePreferences,
  IssueScope,
} from "@w-code/issues/types";
import type {
  StoredPreferences,
  Scope,
  PreferencePatch,
  TextApiId,
  TextProvider,
} from "@w-code/preferences";
import type {
  TaskList,
  TaskSettings,
  TaskWebhook,
  WebhookDelivery,
  WebhookDetails,
} from "@w-code/tasks";
import type { DeviceMethods, SourceMethods } from "@w-code/devices";
import type { SkillMethods } from "./skill";
import type { Policy } from "@w-code/policy";
import type { UpdateState } from "./update";
import type {
  Access,
  RunAccess,
  Provider,
  AgentCommand,
  AgentEvent,
  AgentReply,
  AgentGoal,
  AgentTask,
  ContextUsage,
  LimitHit,
  StepPatches,
  TokenUsage,
  ToolStep,
} from "@w-code/agents";
import type { AgentOptions } from "@w-code/agents/agentOptions";
import type { AccountEntry, AccountInput } from "@w-code/agents/accounts";
import type { RegistryAgent } from "@w-code/agents/registry";
import type { CliInfo, CliRun } from "@w-code/agents/clis";
import type { Found } from "@w-code/agents/providers";
import type { ProviderLimits, ResetCredits, ResetOutcome, UsageWindow } from "@w-code/agents/limits";
import type { UsageAgent } from "@w-code/agents/usageAgents";
import type { LimitSourceKind, SourceReading } from "@w-code/agents/limitSources";
import type { TextApiAccess, TextApiKind } from "@w-code/agents/textApis";
import type { PublishState } from "./publish";
import type { Diagnostics, LowResources, Problem, ResourceSample } from "@w-code/diagnostics";
import type { FoundServer, McpServerEntry, McpServerInput } from "@w-code/mcp";
import type { ForgeAccount, SignIn } from "@w-code/forges/services";
import type { GitHubHost } from "@w-code/github/accounts";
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
  CheckedOutPull,
  ViewedFiles,
} from "@w-code/pulls/model";
import type { ReviewGuide } from "@w-code/pulls/guide";
export type { Access, RunAccess, Provider, UsageAgent, AgentEvent, TokenUsage };
/**
 * A short text file, whose `text` goes along, or a `file`: the full path of the host's copy, with
 * its `size`. If the provider can see it, `image` is a small preview. A SnapShot, which has a
 * `source`, and drafts saved by older versions hold the whole image there and no `file`. For a
 * folder `name` is its full path, and for a secret `secret` is the host's file that holds its value.
 */
export type Attachment = {
  name: string;
  text?: string;
  image?: string;
  file?: string;
  size?: number;
  folder?: true;
  secret?: string;
  source?: import("@w-code/snapshots").SnapShotSource;
  /** What the user wrote about the lines of a diff. `name` says which, and `text` quotes them. */
  comment?: string;
};
type FollowUpContent = { text: string; attachments?: Attachment[] };
export type FollowUp = FollowUpContent & { id: string };
/** A draft put aside, for any thread. */
export type Stashed = FollowUp & { at: number };
export type ProviderStatus = "running" | "done" | "reasoning";
export type Message = {
  stoppedByUser?: boolean;
  providerStatuses?: ProviderStatus[];
  role: "user" | "assistant" | "error";
  text: string;
  /** The title of the thread whose agent sent this message. The user sent the others. */
  from?: string;
  /** The id of that thread. Missing when a script or an outside agent sent it. */
  fromThread?: string;
  turnId?: string;
  createdAt?: number;
  finishedAt?: number;
  steps?: ToolStep[];
  /** Set in place of `steps` when the host keeps them apart. `turnSteps` gives them. */
  stepCount?: number;
  /** What the agent sent with `send_to_user`, when its steps are kept apart. */
  sent?: { stepIndex: number; text: string }[];
  /** Codex's goal, when this turn changed it. Null once it was cleared. */
  goal?: AgentGoal | null;
  /** The agent's task list, as it last was in this turn. */
  tasks?: AgentTask[];
  /** Distinct steps first seen before the last answer began, including preparation. */
  answerStepIndex?: number;
  /**
   * Progress messages and earlier answers, anchored before the next distinct tool. A steer
   * is what the user sent into the running turn at that point.
   */
  workMessages?: {
    stepIndex: number;
    text: string;
    commentary?: true;
    steer?: true;
    /** What the steer brought along. */
    attachments?: Attachment[];
  }[];
  /** Work messages preceding the answer when later commentary shares its step index. */
  answerWorkIndex?: number;
  /** What the user sent along. The host's copies stay as long as something saved names them. */
  attachments?: Attachment[];
  /** Only the names, in messages saved by older versions. */
  files?: string[];
  /** Set on the message that `/clear` made the first of a new session. */
  fresh?: true;
  /** What a user's message ran on. An empty model is the CLI's own choice. */
  ran?: Pick<Thread, "provider" | "account" | "model">;
  usage?: TokenUsage;
  /** How full the model's context window was after this turn. */
  context?: ContextUsage;
  /** Set on an error when the turn stopped at a usage limit. */
  limit?: LimitHit;
};
/** The tokens one turn used, as the host recorded them when the provider reported them. */
export type UsageRecord = TokenUsage & {
  thread: string;
  turn: string;
  provider: Provider;
  /** Empty when the thread left the model to the CLI and the CLI did not name it. */
  model: string;
  time: number;
  /** Set for a call that wrote a text, such as a title. It is no turn, and `turn` its own ID. */
  kind?: "title" | "commit" | "suggestion" | "pull" | "guide" | "branch";
};
export type { Repository } from "./repository";
/**
 * What the CLIs' session logs hold and `usage` does not. `session` is an index into `sessions`,
 * and `time` starts a quarter of an hour. A row with a `thread` is of a turn of the app that was
 * stopped, or of a subagent, and every other one was used outside of the app.
 */
export type LoggedUsage = {
  sessions: { id: string; provider: UsageAgent; folder: string }[];
  rows: (Omit<TokenUsage, "model"> & {
    session: number;
    model: string;
    time: number;
    thread?: string;
  })[];
};
/** In bytes. `failed` counts the logs that could not be read. */
export type LogProgress = { read: number; total: number; failed: number };
export type { ProviderLimits, ResetCredits, ResetOutcome, UsageWindow };
/** US dollars per token. */
export type ModelPrice = { input: number; output: number; cacheRead: number; cacheWrite: number };
export type LimitSource = {
  id: string;
  kind: LimitSourceKind;
  label: string;
  url: string;
  /** Whether a token is kept for it. The token itself never leaves the host. */
  token: boolean;
};
export type LimitSourceInput = { kind: LimitSourceKind; label: string; url: string; token: string };
export type SourceLimits = { id: string; kind: LimitSourceKind; label: string; checkedAt: number } & (
  SourceReading | { error: string }
);
/** A model API that writes titles, commit messages and other short texts. Its key never leaves the host. */
export type TextApi = {
  id: TextApiId;
  kind: TextApiKind;
  label: string;
  url: string;
  model: string;
};
export type TextApiInput = Omit<TextApiAccess, "label"> & { label?: string };
/** What the user can clear. Threads, drafts, settings and worktrees are none of these. */
export type MaintenanceReport = {
  time: number;
  bytes: number;
  removed: number;
  kept: number;
  failed: number;
  entries: { kind: "Browser artifacts" | "Rotated logs" | "Worktrees"; path: string; result: "removed" | "kept" | "failed"; reason?: string; bytes?: number }[];
};
export type StoragePart = "usage" | "space" | "log" | "secrets" | "temporary";
export type Storage = {
  folder: string;
  /** Attached files, and what the database holds of threads, drafts, turns, checkpoints and settings. */
  kept: number;
  /** The web view's cache, when it is in the profile. The web view keeps it in use and manages it. */
  window: number;
} & Record<StoragePart, { bytes: number; count: number }>;
export type { Project, ProjectAction, ProjectColor, ProjectIcon, ProjectPatch } from "./project";
export type ThreadGroup = { id: string; name: string; icon?: ProjectIcon };
export type Thread = {
  issues?: IssueLink[];
  pullRequests?: PullLink[];
  id: string;
  project: string;
  /** A checkout of the project that this thread works in instead of the project folder. */
  worktree?: string;
  /** What the user picked for a thread without messages. Settings decide without it. */
  start?: ThreadStart;
  /** The branch of the project folder when the thread last ran there. */
  branch?: string;
  /** Set when it came from another folder. The turns before `at` are recorded under the folders in `from`. */
  moved?: { at: number; from: string[] };
  title: string;
  provider: Provider;
  /** The account of the provider, where it is not the first one. */
  account?: string;
  model: string;
  /** One of the reasoning levels the model's CLI reports. */
  effort?: string;
  /** What the user set of the options an ACP agent lists. */
  agentOptions?: AgentOptions;
  /** One of the speeds the model has for the account, or `STANDARD`. */
  speed?: string;
  /** Claude plans the work as workflows of many agents. It takes Full access. */
  ultracode?: boolean;
  access: Access;
  sessionId?: string;
  /** The session belongs to another conversation. The next request copies it into one of its own. */
  forkSession?: boolean;
  /** Set by a rewind. The next Claude request resumes the session after this assistant message. */
  resumeSessionAt?: string;
  /** The session of the account the user switched from, while `turn` is still the last one. */
  left?: Pick<Thread, "provider" | "account" | "sessionId" | "forkSession" | "resumeSessionAt"> & {
    turn?: string;
  };
  /** The user turned off compacting this thread before a message when it was idle for long. */
  keepHistory?: boolean;
  /** Set by `/clear`. The next message starts a session that knows nothing of the earlier ones. */
  fresh?: true;
  parent?: string;
  /** A side chat of its parent. It shows beside the parent and on no list of threads. */
  side?: true;
  /** Threads that share a goal, also from several projects. Each one holds the name and icon. */
  group?: ThreadGroup;
  settled: boolean;
  pinned: boolean;
  createdAt?: number;
  settledAt?: number;
  /** The value of updated when inactivity settled this thread. Reopening it then sticks. */
  autoSettled?: number;
  /** Neither inactivity nor a merged pull request settles this thread. */
  neverAutoSettle?: true;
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
  editorGroups?: import("@w-code/editor/groups").EditorGroup[];
  activeGroup?: string;
  active: string;
  draft: string;
  attachments?: Attachment[];
  /** The folders attached to messages so far. Each turn gets them all, or Claude could not read them. */
  folders?: string[];
  queue?: FollowUp[];
  queueHeld?: boolean;
  /** Set while the message box holds the queued message `id`, with what goes back afterwards. */
  editing?: {
    id: string;
    draft: string;
    attachments?: Attachment[];
    /** Whether the queue was paused before. */
    held: boolean;
    /** Whether a turn was running. Its end would have sent the message. */
    running: boolean;
  };
  /** Set while the thread waits for its usage limit to reset, to go on by itself then. */
  resumeAtReset?: boolean;
  /** Pull requests whose news continue this thread. */
  watching?: import("@w-code/pulls/watch").PullWatch[];
  /** The name of the scheduled task that started this thread. */
  scheduled?: string;
  scheduledTaskId?: string;
  /** Set when an agent started this thread. A delegate works on a task of its `parent`. */
  agent?: "thread" | "delegate";
  /** Set once another machine has the thread. This one is read-only then. */
  movedTo?: import("@w-code/remote/types").MovedTo;
  /** The saved Claude or Codex session this thread was imported from. */
  imported?: string;
};
/** A conversation that Claude Code or Codex saved in its own folder. */
export type SavedSession = {
  provider: "codex" | "claude";
  id: string;
  title: string;
  folder: string;
  updated: number;
  /** The folder is gone, so nothing can run there. */
  missing?: true;
  /** The listed project the folder belongs to. */
  home?: Pick<Thread, "project" | "worktree">;
};
export type SavedConversation = {
  model: string;
  messages: Message[];
  /** How many messages after the first were left out of a long conversation. */
  omitted: number;
};
/** An entry of the user's own todo list for a project. */
export type Todo = {
  id: string;
  title: string;
  notes?: string;
  status: "open" | "doing" | "blocked" | "review" | "done";
  /** What a blocked todo waits for. */
  blockedBy?: string;
  steps?: { id: string; text: string; done: boolean }[];
  /** The thread started from the todo. */
  thread?: string;
  priority?: "high" | "medium" | "low";
  createdAt: number;
  /** When it got its status. Absent while it has the first one. */
  movedAt?: number;
};
/** The stylesheet a look builds on. Library themes add a palette on top. */
export type Theme = "dark" | "light" | "midnight";
export type State = {
  findOptions?: Partial<import("@w-code/editor/search").FindOptions>;
  issuePreferences?: IssuePreferences;
  threadbar?: {
    folders?: boolean;
    sort?: "updated_at" | "created_at";
    expanded?: Record<string, boolean>;
    /** The ids of the projects as the user placed them, while their order is manual. */
    projects?: string[];
  };
  /** @deprecated Older clients stored this per screen. Details now follow the available space. */
  detailsHidden?: boolean;
  pullViews?: { name: string; filters: PullFilters }[];
  /** Lists the pull requests of all projects. */
  pullsEverywhere?: boolean;
  /** Each project's todos, by project id. They stay when the project is removed, as its threads do. */
  todos?: Record<string, Todo[]>;
  /** Drafts put aside, the newest first. */
  stash?: Stashed[];
  /** The tabs closed last, the newest first. */
  closedTabs?: import("@w-code/editor/closedTabs").ClosedTab[];
  local?: import("@w-code/extensions").LocalExtension[];
  /** Unsaved editor text, by workspace root and then by path. */
  recovery?: Record<string, Record<string, { text: string; saved: string; version: string }>>;
  /** Projects whose threads the sidebar lists. Absent or empty lists every project. */
  projectScope?: string[];
  threads: Thread[];
  current: string | null;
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
export type ChangeBreakdown = Record<
  "code" | "tests" | "mocks" | "generated" | "docs",
  { added: number; removed: number }
>;
export type Repo = {
  branch: string;
  changes: { path: string; status: string }[];
  /** Changes since the merge base with baseRef, or since HEAD without one. Includes new files. */
  lines?: { added: number; removed: number; baseRef?: string; breakdown?: ChangeBreakdown };
  checkout?: {
    revision: string;
    /** Changes with what is staged, and not with the files on disk. */
    index?: string;
    head: string;
    /** The branch it tracks, such as "origin/main". `ahead` and `behind` count against it. */
    upstream?: string;
    ahead: number;
    behind: number;
    readOnly?: string;
    staged: GitEntry[];
    unstaged: GitEntry[];
  };
};
export type Branches = {
  local: LocalBranch[];
  /** With the remote's name, such as "origin/main". */
  remote: string[];
  tags: string[];
  /** Local branches that were checked out before, the last one first. */
  recent: string[];
  /** The branch the others start from, such as "main". Its name on the remote, where there is one. */
  default?: string;
};
export type LocalBranch = {
  name: string;
  /** The worktree that has the branch open. Git allows only one. */
  elsewhere?: string;
  /** The branch it tracks, such as "origin/main". `ahead` and `behind` count against it. */
  upstream?: string;
  ahead: number;
  behind: number;
};
/** `ref` and `from` are full names, such as "refs/remotes/origin/main". */
export type BranchAction =
  | { kind: "checkout"; ref: string }
  | { kind: "revision"; revision: string }
  | { kind: "create"; name: string; from?: string }
  | { kind: "merge"; ref: string }
  /** Fetches, then merges the tracked branch. */
  | { kind: "update" }
  | { kind: "rename"; ref: string; name: string }
  /** Without `force`, a branch with unmerged commits stays. */
  | { kind: "delete"; ref: string; force?: boolean };
/** Installed versions, and the GitHub login. Never a token. */
export type SourceControlStatus = {
  jj?: string;
  githubApp?:boolean;
  git?: string;
  gh?: string;
  account?: string;
  /** The CLI of Cursor Origin, when it is installed. */
  origin?: { account?: string };
};
/** `parent` is the full path of the folder that holds `folders`. */
export type FolderListing = { parent: string; folders: string[] };
/** `clone` is the address for the protocol the GitHub CLI is set to use. */
export type RepositoryInfo = { name: string; url: string; clone: string };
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
export const MAX_EXPLORER_FOLDERS = 64;
export type ExplorerOperation =
  | { kind: "create"; path: string }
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
  /** W Code made it, so W Code can remove it. */
  created?: true;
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
      /** Whether to fetch `ref` first. A setting decides without it. */
      fromRemote?: boolean;
      context?: WorktreeCatalog["context"];
      /** Repositories inside the project that get a worktree in it, on a branch of the same name. */
      repositories?: string[];
    };
export type ActiveTurn = Pick<
  TurnSummary,
  "id" | "access" | "provider" | "account" | "userText" | "started"
> & {
  thread: string;
  workspace: string;
  /** It began a session that knows nothing of the earlier ones. */
  fresh?: true;
};
/** A turn an agent started. `from` is the title of the thread that agent works in. */
export type AgentTurn = ActiveTurn & Required<Pick<Message, "from">> & Pick<Message, "fromThread">;
/** What agents did in the app since the workbench last asked. */
export type AgentEvents = {
  version: number;
  /** Threads no saved state holds yet, and those of their turns that still run. */
  threads: Thread[];
  activeTurns: ActiveTurn[];
  /** Turns agents started whose end no saved state holds yet, also in threads that were there before. */
  turns: AgentTurn[];
  /** The project list, once an agent changed it. */
  projects?: Project[];
  /** Pull requests and issues agents opened, for the threads to link. */
  links: AgentLink[];
  commands: LeftCommands[];
};
export type AgentLink = { thread: string } & ({ pull: PullLink } | { issue: IssueLink });
/** Device preferences and the overrides of every listed project, by project id. */
export type PreferenceSnapshot = Pick<StoredPreferences, "device"> & {
  keybindingsProblem?: string;
  projects: Record<string, StoredPreferences["project"]>;
  /** What the `w.json` of each project suggests. */
  shared?: Record<string, StoredPreferences["shared"]>;
};
/** A project and the saved threads that return with it. */
export type AddedProject = {
  project: Project;
  threads: Thread[];
  /** The overrides saved for this project. */
  preferences?: StoredPreferences["project"];
  /** What its `w.json` suggests. */
  shared?: StoredPreferences["shared"];
  recovery?: State["recovery"];
  activeTurns?: ActiveTurn[];
};
/** What an agent CLI says about itself. `signedIn` is left out when it did not say. */
export type AgentStatus = { installed: boolean; signedIn?: boolean };
export type CliCommandState = {
  installedPath?: string;
  shadowedBy?: string;
  onPath: boolean;
  pathSetup?: string;
  added?: boolean;
};

export type TelemetryStatus = {
  tier: import("@w-code/preferences").Preferences["telemetryTier"];
  destination?: string;
  locked: boolean;
};

export type Info = {
  cliCommand?: boolean;
  activeTurns?: ActiveTurn[];
  /** The threads whose last turn the last close cut short, and which should now go on. */
  cutShort?: string[];
  /** The threads in this state that are newer than what is saved. */
  unsaved?: string[];
  worktrees?: boolean;
  /** The names of the shells the host found, its default first. Settings can add more. */
  terminalProfiles?: string[];
  /** The shells that run already, for a page that loads again. */
  terminals?: import("./terminal").TerminalState;
  /** The built-in browser is on. */
  browser?: boolean;
  preferences?: PreferenceSnapshot;
  projects: Project[];
  /** The project named when the app was started. Reported once. */
  startProject?: string;
  /** Whether the first account of each provider is on and its CLI was found. */
  providers: Found;
  /** Every account, the first one of each provider included. */
  accounts?: AccountEntry[];
  /** A new profile whose setup page was not finished. */
  setup?: boolean;
  /** What the administrator of this computer decided. */
  policy?: Policy;
  /** This copy of the app can install its own updates. */
  updates?: boolean;
  windows: boolean;
  /** This window can take SnapShots. */
  snapShots?: boolean;
  /** The host has native dialogs. */
  desktop: boolean;
  connectAvailable?: boolean;
  canRestartLocal?: boolean;
  balanceEnvironments?: boolean;
  agentFeedback?: { destination?: string };
  telemetry?: { locked: boolean; destination?: string };
  /** The host can put a file on the clipboard. */
  copyFiles?: boolean;
  /** The shell can show a thread in a window of its own. */
  popouts?: boolean;
  fastWorktreeCheckout?: boolean;
  /**
   * Present when this window can show a custom frontend. `saved` is its remembered address or
   * build folder, and it is not `active` when that was unavailable at the start.
   */
  frontend?: { saved?: string; active: boolean };
  /** The name of the host's computer, and of this device when it is a paired one. */
  remote?: { host: string; device?: string; scopes?: import("@w-code/remote/types").ClientScope[] };
  /** The folder that holds the projects made with New project. */
  newProjectsFolder: string;
  /** The id of the project that holds the threads started without one. Only the built-in workbench has it. */
  scratch?: string;
  state: State;
};
export type Job = Pick<
  Thread,
  | "id"
  | "provider"
  | "account"
  | "model"
  | "effort"
  | "agentOptions"
  | "speed"
  | "ultracode"
  | "sessionId"
  | "forkSession"
  | "resumeSessionAt"
  | "folders"
  | "fresh"
> & {
  /** The root of the thread's workspace. */
  workspace: string;
  /** The thread's project. A worktree can be open as a project too, so its folder names the wrong one. */
  project?: string;
  access: RunAccess;
  prompt: string;
  userText?: string;
  prepareWorkspace?: boolean;
  turnId?: string;
  /** Data URLs, or paths of the host's copies. */
  images?: string[];
};
/** What the user sends into a running turn. Its journal records `text` and `attachments`. */
export type SteerMessage = FollowUpContent & { prompt: string; images?: string[] };
export type WireEvent =
  | AgentEvent
  /** The user's message, at the point the running turn was sent it. */
  | { type: "steer"; value: string; attachments?: Attachment[] }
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
  account?: string;
  access: RunAccess;
  userText: string;
  status: "running" | "completed" | "interrupted" | "failed" | "rolled_back";
  coverage: string;
};
/** A piece of a command's output. `whole` replaces what came before, and `cut` says its start is gone. */
export type OutputFrame = { value: string; whole?: boolean; cut?: true };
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
export type PreviewFile = { url: string; size: number };
/** Calls that act in one workspace. On the wire each takes the workspace root as its first argument. */
export type WorkspaceMethods = IssueMethods & {
  turns: (thread: string) => TurnSummary[];
  turnEvents: (thread: string, turn: string, afterSequence?: number) => TurnEvent[];
  turnChanges: (thread: string, turn: string) => TurnChange[];
  /** Whether the checkpoint changed at least three files or fifty lines. */
  largeTurnDiff: (thread: string, turn: string) => boolean;
  /** What each tool call of the turn changed, in order. A running turn has those that finished. */
  turnPatches: (thread: string, turn: string) => StepPatches[];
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
  list: (path: string) => Entry[];
  explore: (path: string) => ExplorerEntry[];
  /** One result per requested folder, in order, even if a folder disappeared. */
  exploreMany: (paths: string[]) => (ExplorerEntry[] | { error: string })[];
  findPaths: (query: string, showHidden?: boolean) => { entries: ExplorerEntry[]; truncated: boolean };
  files: () => { paths: string[]; truncated: boolean };
  changeEntry: (operation: ExplorerOperation) => boolean;
  revealEntry: (path: string) => boolean;
  /** Opens a file or folder in another app on the host's computer. An empty path is the workspace. */
  openIn: (path: string, target: OpenTarget["id"], place?: Place) => boolean;
  /**
   * The full path of a folder to attach to a message. A host with native dialogs asks for it,
   * others take a typed path. Null when the user cancels.
   */
  attachFolder: (path?: string) => string | null;
  /** An image file a reply names, as a data URL. The path can be outside the project. */
  replyImage: (path: string) => string;
  /**
   * The files that text from a terminal names, null for text that names none. A relative path is
   * read from `folders` and then from the root.
   */
  locateFiles: (texts: string[], folders?: string[]) => (string | null)[];
  /** Where a preview loads a file of any size from. The URL changes when the file does. */
  previewFile: (path: string) => PreviewFile;
  /** The same for a file a reply names, which can be outside the project. `file` is its full path. */
  replyFile: (path: string) => PreviewFile & { file: string };
  revealReplyFile: (path: string) => boolean;
  /** Puts a file on the clipboard, by any name a reply can have for it. Not its text. */
  copyFile: (path: string) => boolean;
  read: (path: string) => { text: string; version: string };
  save: (path: string, text: string, version: string | null) => { version: string };
  /** The commands and skills the agent itself would run in this folder. */
  agentCommands: (provider: Provider, access: Access, account?: string) => AgentCommand[];
  search: (query: string) => Match[];
  searchContents: (options: SearchOptions) => SearchResults;
  git: () => Repo;
  worktrees: (thread?: string) => WorktreeCatalog;
  /** Null where no worktree can be made: without Git, or before the first commit. */
  worktreeStart: () => WorktreeStart | null;
  /** Makes a worktree from this branch for the message that is being written. It is kept for minutes. */
  prepareWorktree: (ref: string, fromRemote?: boolean) => null;
  /** The branch each checkout of this repository has open, by its root. Reads no file states. */
  worktreeBranches: () => Record<string, string>;
  /** Returns the root of the checkout, for a thread to name as its `worktree`. */
  openWorktree: (request: WorktreeRequest) => { root: string; draft?: string };
  /** What removing a worktree would delete. Changes nothing. */
  worktreeLoss: (path: string) => WorktreeLoss;
  /** The same for every worktree W Code made for this project. */
  worktreeLosses: () => WorktreeLoss[];
  /** Removes a worktree W Code made, once its reviewed loss still matches. */
  removeWorktree: (
    path: string,
    removal: WorktreeRemoval,
  ) => { removed: RemovedWorktree; warning?: string };
  /** Makes a removed worktree again at the same path, from its branch. */
  restoreWorktree: (path: string) => { root: string };
  diff: (path: string, scope?: GitScope, from?: string | null) => string;
  indexIndentation: (path: string) => { label: string; tabSize: number } | null;
  /** Files and folders for language services, node_modules included. Read-only. */
  sourceFiles: (request: SourceRequest) => SourceReply;
  gitAction: (action: GitAction) => boolean;
  /**
   * Writes a title from a thread's first message with a one-shot model call. `previous` is the
   * title it replaces when the user asked for a new one.
   */
  generateTitle: (request: {
    thread: string;
    provider: Provider;
    account?: string;
    message: string;
    previous?: string;
  }) => string;
  /** Names the branch of a new worktree after a thread's first message, with a one-shot model call. */
  generateBranchName: (request: {
    thread: string;
    provider: Provider;
    account?: string;
    message: string;
  }) => string;
  /**
   * Predicts what the user sends after a reply, with a one-shot model call. Empty when nothing
   * suggests itself or the setting is off.
   */
  suggestPrompt: (request: {
    thread: string;
    provider: Provider;
    account?: string;
    conversation: string;
  }) => string;
  /**
   * Writes a commit message for the staged changes, or for every change when nothing is staged.
   * It commits nothing. `skipped` names the files that may hold secrets and were not sent.
   */
  generateCommitMessage: (
    thread: string,
    provider: Provider,
    account?: string,
  ) => { message: string; skipped: string[] };
  cancelCommitMessage: (thread: string) => boolean;
  /** Writes a title and description for the commits `base` lacks. It creates nothing. */
  generatePullText: (
    thread: string,
    provider: Provider,
    base: string,
    account?: string,
  ) => { title: string; body: string; skipped: string[] };
  cancelPullText: (thread: string) => boolean;
  pulls: (filters: PullFilters, after: string | null) => PullPage;
  /** The start of the list as it was read last, if that was with these filters. */
  lastPulls: (filters: PullFilters) => PullPage | null;
  lastIssues: (filters: IssueFilters, scope?: IssueScope) => IssuePage | null;
  pull: (ref: PullRef) => PullDetail;
  pullLinks: (refs: PullRef[]) => PullLink[];
  /** The files of the whole pull request, or of one of its commits. */
  pullFiles: (ref: PullRef, page: number, commit?: string) => PullFile[];
  /** Empty where the service cannot show single commits. */
  pullCommits: (ref: PullRef) => PullCommit[];
  pullViewed: (ref: PullRef) => ViewedFiles;
  /** Writes to a pull request. When the service refuses, the error is its own reason. */
  pullAction: (ref: PullRef, action: PullAction) => PullRef | null;
  /**
   * Checks it out here or in a worktree. A number is one of this repository. Commits and changes
   * that are not in it stay.
   */
  checkoutPull: (ref: PullRef | number, place: "worktree" | "checkout") => CheckedOutPull;
  /** The reactions on the description and the comments with these IDs. */
  pullReactions: (ref: PullRef, ids: string[]) => PullReactions;
  /** An address that shows an image uploaded to a private repository for a few minutes. */
  signedUpload: (url: string) => string;
  /** The guide last written for the pull request at this address. */
  pullGuide: (url: string) => ReviewGuide | null;
  /** Writes a guide with a one-shot model call and keeps it on this computer. */
  writePullGuide: (
    thread: string,
    provider: Provider,
    pull: PullRef & { url: string },
    account?: string,
  ) => ReviewGuide;
  cancelPullGuide: (url: string) => boolean;
  /** Labels and people a pull request can get. */
  pullOptions: (search: string) => PullOptions;
  branches: () => Branches;
  /**
   * The Git repositories in this folder and those added to its project, after the folder's own.
   * Empty when there are none besides that one.
   */
  repositories: () => Repository[];
  /** Returns the files this removed from the checkout. Refused while an agent works in it. */
  branchAction: (action: BranchAction) => string[];
  /** Pushes the checked out branch to the same name on origin. `head` is the commit on screen. */
  push: (head: string) => boolean;
  /** Stops the push that is running. False when there is none. */
  cancelPush: () => boolean;
  publishState: () => PublishState;
  /** Starts a Git repository in a folder that is in none. Commits nothing. */
  initGit: () => boolean;
  /**
   * Creates a GitHub repository for a checkout without an origin, pushes the branch to it and
   * returns its `owner/name`. A name alone is one of the signed-in account's.
   */
  publishRepository: (name: string, visibility: "private" | "public", account?:string) => string;
  /** What a pull request from the checked out branch would hold. Changes nothing. */
  pullDraft: (base?: string) => PullDraft;
  /** Pushes the branch and opens a pull request on GitHub. */
  createPull: (pull: NewPull) => PullLink;
  fetchRemote: (allowAutoPull?: boolean) => Repo;
  /** Opens a custom frontend for this workspace's project. */
  openFrontend: () => boolean;
};
/**
 * A tool of W Code that agents use unasked in a project: either its calls that reach other folders
 * or other people, or those that don't.
 */
export type ToolApproval = { project: string; tool: string; outside: boolean; time: number };
/** Only the fields the Archive page needs from projects outside the live workbench. */
export type ArchiveEntry = Pick<Thread,
  "id" | "project" | "title" | "branch" | "issues" | "pullRequests" | "createdAt" | "updated" | "archivedAt"
>;

/** Read-only conversations on a paired machine. Only a selected thread includes messages. */
export type LinkedThread = Pick<Thread, "id" | "title" | "updated"> & {
  messages?: Pick<Message, "role" | "text">[];
  running?: boolean;
};

export type TaskThread = Pick<
  Thread,
  | "id"
  | "title"
  | "updated"
  | "project"
  | "provider"
  | "account"
  | "model"
  | "access"
  | "effort"
  | "speed"
  | "ultracode"
  | "side"
  | "archivedAt"
>;
export type TaskIndex = {
  list: TaskList;
  projects: Pick<Project, "id" | "name" | "root" | "archived" | "pinned">[];
  threads: TaskThread[];
  writable: boolean;
  policy?: Policy;
  accounts: AccountEntry[];
};
export type TaskMethod =
  | "taskIndex"
  | "runTask"
  | "saveTask"
  | "stopTask"
  | "removeTask"
  | "pauseTasks"
  | "taskWebhook"
  | "webhookDeliveries"
  | "webhookDelivery"
  | "worktreeStart"
  | "models";

export type DeviceSettingMethod =
  | keyof SourceMethods
  | "deviceVersions"
  | "refreshDevices"
  | "checkDeviceMachine"
  | "deviceSettings";
export type DevicePreferences = Pick<
  import("@w-code/preferences").Preferences,
  "devices" | "agentDevices" | "deviceMachines"
>;
export type LabsSnapshot = {
  settings: Pick<import("@w-code/preferences").Preferences, import("@w-code/preferences").ServerLab>;
  locked: import("@w-code/preferences").ServerLab[];
  fastCheckout: boolean;
};
export type Methods = {
  labsSettings: (
    machine?: string | null,
    patch?: import("@w-code/preferences").LabsPatch,
  ) => LabsSnapshot;
  linkedDevice: (machine: string, method: DeviceSettingMethod, args: unknown[]) => unknown;
  deviceSettings: (
    patch?: Partial<DevicePreferences>,
    project?: string,
    reset?: boolean,
  ) => {
    settings: DevicePreferences;
    state: ReturnType<DeviceMethods["devices"]>;
    locked: (keyof DevicePreferences)[];
    projects: { id: string; name: string; agentDevices?: boolean }[];
    sources: ReturnType<SourceMethods["deviceSources"]>;
  };
} & {
  [M in keyof WorkspaceMethods]: (
    workspace: string,
    ...args: Parameters<WorkspaceMethods[M]>
  ) => ReturnType<WorkspaceMethods[M]>;
} & {
  linkedThreads: (id?: string | null, machine?: string) => LinkedThread[];
  connect: (
    action: import("@w-code/connect/types").ConnectAction,
  ) => import("@w-code/connect/types").ConnectSnapshot;
  preferences: (
    ...args: [] | [scope: Scope, patch: PreferencePatch, project?: string]
  ) => PreferenceSnapshot;
  /** Extensions with color themes on Open VSX. */
  searchThemes: (
    query: string,
    sort: import("@w-code/themes/openVsx").ThemeSort,
  ) => import("@w-code/themes/openVsx").ThemeExtension[];
  /** Downloads one of them and reads the colors of its themes. */
  extensionThemes: (id: string, version: string) => import("@w-code/themes/files").ImportedTheme[];
  projects: () => Project[];
  /**
   * Without a path the host asks for a folder, and so it does for every custom frontend when it
   * has a dialog. Null when the user cancels. `create` makes a folder that does not exist.
   */
  addProject: (path?: string, create?: boolean) => AddedProject | null;
  /** The folders in `path`, where `~/` is the home folder. Null when it is not a folder. */
  browseFolders: (path: string) => FolderListing | null;
  /** Asks for a folder with the native dialog, which opens at `startIn`. Null when the user cancels. */
  pickFolder: (startIn: string) => string | null;
  /** Adds a new Git repository in a folder named after `name`. */
  newProject: (name: string) => AddedProject & { commitError?: string };
  /** The project of the threads started without one. Its folder is created when it is missing. */
  openScratch: () => AddedProject;
  /** Writes what an agent needs to look into a problem with W Code. Returns the draft to start with. */
  triage: () => string;
  /** Makes a folder inside that project for the thread `id`, named after `title`. */
  ownFolder: (id: string, title: string) => string;
  /**
   * The prompt links the desktop app received since the last call. They come from outside. The app
   * raises a `prompt-link` event on the page when there are new ones.
   */
  takePromptLinks: () => string[];
  /** The branch each open checkout has checked out, by its root. */
  checkedOut: () => Record<string, string>;
  /** The GitHub `owner/name` of each open project that has one, by project id. */
  projectRepositories: () => Record<string, string>;
  /** The Git origin of each project that has one, by project id. */
  projectRemotes: () => Record<string, import("./project").ProjectRemote>;
  /** The repositories in the project's folder and the folders the user added to it. */
  projectFolders: (id: string) => import("./project").ProjectFolders;
  /** Creates a private GitHub repository for a new project, pushes to it and returns its name. */
  publishProject: (id: string) => string;
  /** Looks up `owner/name` on GitHub. A name alone is one of the signed-in account's. */
  findRepository: (name: string) => RepositoryInfo;
  /** Clones into a new or empty folder and adds that as a project. */
  cloneProject: (url: string, folder: string) => AddedProject;
  /** Takes the project off the list. Its files and saved threads stay. */
  removeProject: (id: string) => boolean;
  /** Hides the project and its threads. Both stay saved. */
  archiveProject: (id: string) => Project;
  restoreProject: (id: string) => AddedProject;
  /** Whether there is no folder at `path`. */
  folderMissing: (path: string) => boolean;
  /** The project's folder moved to `folder`. Its id, threads and settings stay. */
  changeProjectFolder: (id: string, folder: string) => AddedProject;
  /** Changes a project's name or icon. */
  updateProject: (id: string, patch: ProjectPatch) => Project;
  /**
   * An image of the project as a data URL: the file at `path` in its folder, or else its icon.
   * Null when there is none.
   */
  projectImage: (id: string, path?: string) => string | null;
  /** Saves a secret for a message to a private file and returns its path. It lasts 24 hours. */
  saveSecret: (value: string) => string;
  init: () => Info;
  /** The editors on the host's computer that `openIn` can use. Empty without the desktop app. */
  openTargets: () => OpenTarget[];
  openKeybindings: () => boolean;
  /** Keeps how a thread's terminals are arranged, for the next load of the page. */
  arrangeTerminals: (thread: string, layout: import("./terminal").TerminalLayout | null) => boolean;
  /** Ends a shell and drops what it printed. False when the host has none with this id. */
  endTerminal: (id: string) => boolean;
  models: (provider: Provider, account?: string) => import("@w-code/agents/catalog").Model[];
  /** Every account, with whether its CLI was found. A secret variable is named, never shown. */
  accounts: () => AccountEntry[];
  /** Adds an account, or replaces the one with the same id. */
  saveAccount: (account: AccountInput) => AccountEntry[];
  /** Removes an added account with its saved sign-in. */
  removeAccount: (id: string) => AccountEntry[];
  /** The agents of the ACP Registry that run on this computer. */
  registryAgents: () => RegistryAgent[];
  manageAcp: (
    account: string,
    project: string | null,
    action: import("@w-code/agents/acpManagement").AcpAction,
  ) => import("@w-code/agents/acpManagement").AcpManagement;
  /** Installs an agent of the ACP Registry and adds an account for it. Answers when it is done. */
  addRegistryAgent: (id: string, requestedId?: string) => AccountEntry[];
  /** Asks the account's CLI for its version and sign-in, and lists what can be run for it. */
  cliInfo: (account: string) => CliInfo;
  /** Starts a command that `cliInfo` listed. It must be the exact text the user saw. */
  runCli: (account: string, command: string) => boolean;
  /** The last command started, once it changed after version `seen`. */
  cliRun: (seen: number) => CliRun | null;
  /** Hands the running command a line of input. */
  answerCli: (line: string) => boolean;
  stopCli: () => boolean;
  /** What other pages of this host changed since this one last asked. */
  sync: () => import("./sync").SyncChanges;
  /** Who may reach this host from other devices. Never answered for one of those. */
  sharing: (
    action: import("@w-code/remote/types").AccessAction,
    machine?: string,
  ) => import("@w-code/remote/types").AccessReply;
  access: (
    action: import("@w-code/remote/types").AccessAction,
  ) => import("@w-code/remote/types").AccessReply;
  /** Turns alerts for the phone that asks on or off. Answered for a paired device only. */
  phoneAlerts: (action: import("@w-code/remote/alerts").PhoneAlertAction) => {
    mode: import("@w-code/remote/types").AlertMode;
  };
  /** Links that show one thread to a guest. Never answered for a paired device. */
  guests: (
    action: import("@w-code/remote/types").GuestAction,
  ) => import("@w-code/remote/types").GuestReply;
  outsideAgents: (
    action: import("@w-code/remote/types").OutsideAction,
  ) => import("@w-code/remote/types").OutsideReply;
  /** This computer's connections to W Code on other ones. Never answered for a paired device. */
  localEnvironment: (enabled: boolean, wsl?: string) => boolean;
  sharedProject: (repository: string) => import("@w-code/remote/types").SharedProject | null;
  balanceProject: (project: string) => { id: string; project: string } | null;
  sharedPull: (root: string, method: string, args: unknown[]) => unknown;
  peerLinks: (
    source: string | null,
    change?: { id: string; access: import("@w-code/remote/types").Peer["access"] },
  ) => import("@w-code/remote/types").Peer[];
  linkedThread: (request: import("@w-code/remote/types").LinkedRequest) => unknown;
  machines: (
    action: import("@w-code/remote/types").MachineAction,
  ) => import("@w-code/remote/types").MachineReply;
  /** Web servers that run on this host. Null for a paired device while they are not shared. */
  devServers: () => import("@w-code/browser/types").LocalServer[] | null;
  /** Continues a saved thread on another machine. Never answered for a paired device. */
  moveThread: (id: string, machine: string) => import("@w-code/remote/types").MovedTo;
  /** The two requests a machine sends to move a thread here. */
  offerThread: (
    offer: import("@w-code/remote/types").MoveOffer,
  ) => import("@w-code/remote/types").MovePlace;
  receiveThread: (
    move: import("@w-code/remote/types").MoveThread,
  ) => import("@w-code/remote/types").MoveReceipt;
  /**
   * `projects` lists the projects whose threads this state holds. Others keep theirs. With
   * `partial` the state holds only the threads that changed, `removed` names the ones that are
   * gone, and the rest stay as they are.
   */
  persist: (state: State, projects: string[], partial?: boolean, removed?: string[]) => boolean;
  /** The tool calls of finished turns, by turn, for messages with a `stepCount`. */
  turnSteps: (turns: string[]) => Record<string, ToolStep[]>;
  /** The conversations Claude Code and Codex saved, newest first, without the ones W Code started. */
  savedSessions: () => SavedSession[];
  /** Reads one of them for a new thread. The saved file stays as it is. */
  readSession: (provider: SavedSession["provider"], id: string) => SavedConversation;
  /**
   * Drops the saved turns and checkpoints of a deleted thread. `workspace` is the root the
   * thread worked in. Its folder can be gone.
   */
  forgetThread: (workspace: string, id: string) => boolean;
  /** Opens a web address in the system's browser. False when this host cannot. */
  openLink: (url: string) => boolean;
  /** Shows the built-in workbench window. */
  openBuiltin: () => boolean;
  /**
   * Asks for a dev server or build folder and for trust, then shows it in this window in place of
   * the bundled workbench. It is remembered. False when the user cancels.
   */
  /** Ends the app, after a question while something runs. */
  quit: () => boolean;
  useFrontend: () => boolean;
  /** Forgets the custom frontend and shows the bundled workbench. */
  restoreFrontend: () => boolean;
  /** What the `w.json` of a project shares, and which of its actions are allowed here. */
  projectConfig: (project: string) => ProjectConfig;
  /** Allows shared actions exactly as they were shown. Fails when the file changed since. */
  allowActions: (project: string, actions: ProjectAction[]) => boolean;
  refuseAction: (project: string, name: string) => boolean;
  /** Waits until the server of a preview on this computer answers. False when it does not in time. */
  previewReady: (address: string) => boolean;
  /** Worktrees W Code removed. Threads that worked in one keep naming it. */
  removedWorktrees: () => RemovedWorktree[];
  /** Runs the cleanup rules now, or only returns the last result. Null when none ran yet. */
  cleanWorktrees: (run?: boolean) => CleanupReport | null;
  checkProviders: (refresh?: "manual" | "background") => Info["providers"];
  /** Asks the CLIs the setup page shows whether they are signed in. No model is called. */
  agentStatus: () => Record<TextProvider, AgentStatus>;
  /** Never shows the setup page by itself again. */
  finishSetup: () => boolean;
  /** Null when this copy of the app cannot update itself. */
  updateState: () => UpdateState | null;
  cliCommand: (action: "status" | "install" | "remove" | "addToPath") => CliCommandState;
  /** Check only. The user can review the offer before downloading it. */
  checkForUpdate: () => UpdateState | null;
  downloadUpdate: () => UpdateState | null;
  updateTrack: (
    track: "stable" | "nightly",
    confirm: boolean,
    reviewedVersion?: string,
  ) => { version: string; downloads?: string };
  /** Restarts the app into the downloaded release. Refused while an agent works. */
  installUpdate: (expectedVersion?: string) => boolean;
  /** Every turn's recorded usage, including turns of threads that are no longer listed. */
  usage: () => UsageRecord[];
  /** Usage of agents' sessions the app has no record of, as far as their logs were read. */
  loggedUsage: () => LoggedUsage;
  /** Reads the session logs on. Answers when that is done, or within a second with how far it is. */
  readSessionLogs: () => LogProgress & { done: boolean };
  /** The saved threads of archived projects, which no other call loads. */
  archivedThreads: () => Thread[];
  archiveIndex: (machine?: string) => {
    projects: Project[];
    threads: ArchiveEntry[];
    writable: boolean;
    remotes?: Record<string, import("./project").ProjectRemote>;
  };
  editArchivedThread: (
    project: string,
    id: string,
    action: "unarchive" | "delete",
    machine?: string,
  ) => boolean;
  /**
   * Asks each installed CLI for the account's limits. No model is called. The answer is kept
   * for a minute unless a fresh one is asked for.
   */
  usageLimits: (fresh?: boolean) => ProviderLimits[];
  /** Spends one of the account's banked resets, of the given option if it has any. It cannot be undone. */
  redeemReset: (provider: Provider, option?: string, account?: string) => ResetOutcome;
  /** The quota sources the user added. Never a token. */
  limitSources: () => LimitSource[];
  /** Changes the source with the ID, or adds one. An empty token keeps the saved one. */
  saveLimitSource: (source: LimitSourceInput, id?: string) => LimitSource[];
  removeLimitSource: (id: string) => LimitSource[];
  /** What the added sources report. Kept for a minute as `usageLimits` is. */
  sourceLimits: (fresh?: boolean) => SourceLimits[];
  /** The text generators the user added. Never a key. */
  textApis: () => TextApi[];
  /** Asks a saved generator, or one that is about to be added, for its models. */
  textApiModels: (from: string | TextApiInput) => string[];
  /** Saves a generator once its model has answered a short message. */
  addTextApi: (api: TextApiInput, model: string) => TextApi[];
  setTextApiModel: (id: string, model: string) => TextApi[];
  testTextApi: (id: string) => boolean;
  removeTextApi: (id: string) => TextApi[];
  /** The app's own log, processes and versions. Nothing in it is private. */
  diagnostics: () => Diagnostics;
  telemetrySettings: (
    machine?: string | null,
    change?: { from: TelemetryStatus["tier"]; tier: TelemetryStatus["tier"]; destination?: string },
  ) => TelemetryStatus;
  telemetrySummary: () => {
    providers: Record<string, number>;
    errors: number;
    seconds: number;
    failed: number;
  };
  /** Writes the last answer of `diagnostics` to a text file and shows it. Desktop only. */
  saveDiagnostics: () => boolean;
  /** What the app and its processes used over the last hour, oldest first. */
  resourceHistory: () => ResourceSample[];
  /** Empty while memory and disks have enough left. */
  lowResources: () => LowResources;
  /** Ends a process of `diagnostics` and all under it. Only one the app started. */
  endProcess: (pid: number, started: number) => boolean;
  /** Puts an error of the page in the app's log. */
  pageError: (problem: Problem) => boolean;
  /** What the app's data takes up on this computer. */
  maintenanceSettings: (patch?: PreferencePatch) => {
    stored: StoredPreferences;
    agentFeedback?: Info["agentFeedback"];
  };
  linkedMaintenance: (
    machine: string,
    method: "maintenanceSettings" | "maintenance" | "diagnostics" | "resourceHistory",
    args: unknown[],
  ) => unknown;
  hostPower: () => import("@w-code/preferences/background").Power;
  maintenance: (run?: boolean) => {
    enabled: boolean;
    report: MaintenanceReport | null;
    reclaimable: number;
  };
  agentReports: () => { time: number; report: string }[];
  storage: () => Storage;
  /** Deletes one part for good and returns what is left. */
  clearStorage: (part: StoragePart) => Storage;
  /** The list prices of these models. A model without a known price is left out. */
  modelPrices: (models: string[]) => Record<string, ModelPrice>;
  sourceControl: () => SourceControlStatus;
  /** The GitHub servers and accounts that gh is signed in to. */
  githubHosts: () => GitHubHost[];
  startGithubSignIn: () => { id: string; code: string; interval: number };
  pollGithubSignIn: (id: string) => number;
  cancelGithubSignIn: (id: string) => void;
  githubToken: (host: string, token: string | null) => GitHubHost[];
  configureGithub: (host: string, enabled: boolean, repository?: string, login?: string) => GitHubHost[];
  /** Picks the account for a server. Null goes back to the one gh itself uses. */
  useGithubAccount: (host: string, login: string | null) => GitHubHost[];
  /** The services besides GitHub the user signed in to. Never a token. */
  forgeAccounts: () => ForgeAccount[];
  trackerSources: (id: string) => import("@w-code/issues/types").IssueSource[];
  /** Asks the service who the token belongs to, then saves it. Replaces a sign-in for the same address. */
  signInForge: (input: SignIn) => ForgeAccount[];
  signOutForge: (id: string) => ForgeAccount[];
  /** The MCP servers agents get, and what the CLIs last said about them. Never a secret. */
  mcpServers: () => McpServerEntry[];
  /** Adds a server, or replaces the one with the same id. */
  saveMcpServer: (server: McpServerInput) => McpServerEntry[];
  enableMcpServer: (id: string, enabled: boolean) => McpServerEntry[];
  removeMcpServer: (id: string) => McpServerEntry[];
  /** Starts a sign-in and returns the page the user approves it on. */
  signInMcpServer: (id: string) => string;
  /** Answers once the sign-in that is waiting is over. */
  mcpServerSignedIn: (id: string) => McpServerEntry[];
  cancelMcpSignIn: (id: string) => McpServerEntry[];
  signOutMcpServer: (id: string) => McpServerEntry[];
  toolApprovals: () => ToolApproval[];
  /** Asks again before this one, or before all of them. */
  revokeToolApproval: (approval?: ToolApproval) => ToolApproval[];
  /** The servers in the settings of the installed agents, without the values written there. */
  findMcpServers: () => FoundServer[];
  skills: SkillMethods["skills"];
  readSkill: SkillMethods["readSkill"];
  saveSkill: SkillMethods["saveSkill"];
  removeSkill: SkillMethods["removeSkill"];
  findSkills: SkillMethods["findSkills"];
  addSkills: SkillMethods["addSkills"];
  openApp: (id: string) => import("./frame").AppView;
  /** Calls a tool of an app's own server. `ask` names one the user has to allow first. */
  callAppTool: (
    id: string,
    tool: string,
    input: object,
    allowed: boolean,
  ) => { result: object } | { ask: string };
  readAppResource: (id: string, uri: string) => object;
  tasks: () => TaskList;
  taskIndex: () => TaskIndex;
  linkedTask: (machine: string, method: TaskMethod, args: unknown[]) => unknown;
  /**
   * Saves a new scheduled task, or the one with this id. `signingSecret` is what its webhook checks
   * signatures with. Without one the saved secret stays.
   */
  saveTask: (task: TaskSettings, id?: string, signingSecret?: string) => TaskList;
  removeTask: (id: string) => TaskList;
  /** Runs a task once, now, whether or not it is on. Its schedule stays as it is. */
  runTask: (id: string) => TaskList;
  /** Stops the run a task has going, with the steps that would follow, and drops the ones that wait. */
  stopTask: (id: string) => TaskList;
  /** Ends one run of a workflow, also a paused one. */
  stopRun: (run: number) => TaskList;
  /** Lets the step of a run that works come to its end, and starts no further one. */
  pauseRun: (run: number) => TaskList;
  /** Goes on with a paused run, from the step that did not complete. */
  resumeRun: (run: number) => TaskList;
  /** Answers the question a step of a run asks. The run goes on with it. */
  answerRun: (run: number, step: number, answer: string) => TaskList;
  /** What the agent of a workflow's step answered. Steps count from 1. */
  stepResult: (run: number, step: number) => string;
  pauseTasks: (paused: boolean) => TaskList;
  /** The address of a task's webhook, with its secret. `replace` makes a new secret first. */
  taskWebhook: (id: string, replace?: boolean) => TaskWebhook;
  /** The latest requests to a task's webhook, newest first, and one of them in full. */
  webhookDeliveries: (id: string) => WebhookDelivery[];
  webhookDelivery: (id: number) => WebhookDetails;
  /**
   * Answers once tasks or their runs changed after version `seen`, with the threads that runs
   * created and no saved state holds yet. `continued` has the turns they started in other threads
   * and no saved state shows yet, whether or not they still run.
   */
  taskEvents: (seen: number) => {
    version: number;
    threads: Thread[];
    activeTurns: ActiveTurn[];
    continued: ActiveTurn[];
  };
  /** Answers once agents did something in the app after version `seen`. */
  agentEvents: (seen: number) => AgentEvents;
  /** Answers once there is something new after version `seen`. Nothing up to it is kept. */
  snapShots: (seen: number) => import("@w-code/snapshots").SnapShotEvents;
  /** Lets go of the SnapShot shortcuts while the settings record one. */
  pauseSnapShots: (on: boolean) => boolean;
  devices: DeviceMethods["devices"];
  refreshDevices: DeviceMethods["refreshDevices"];
  openDevice: DeviceMethods["openDevice"];
  listDevices: DeviceMethods["listDevices"];
  closeDevice: DeviceMethods["closeDevice"];
  stopDevices: DeviceMethods["stopDevices"];
  deviceAction: DeviceMethods["deviceAction"];
  deviceDetail: DeviceMethods["deviceDetail"];
  testDeviceMachine: DeviceMethods["testDeviceMachine"];
  checkDeviceMachine: DeviceMethods["checkDeviceMachine"];
  deviceVersions: DeviceMethods["deviceVersions"];
  deviceSources: SourceMethods["deviceSources"];
  saveDeviceSource: SourceMethods["saveDeviceSource"];
  removeDeviceSource: SourceMethods["removeDeviceSource"];
  checkDeviceSource: SourceMethods["checkDeviceSource"];
  /** `thread` names the window of that thread. Without it the title is the main window's. */
  windowTitle: (title: string, thread?: string) => boolean;
  /** Puts a count on the app's taskbar button. `picture` is the badge as a PNG in Base64. */
  windowBadge: (count: number, picture?: string) => boolean;
  /** Shows a thread, or only its browser, in a window of its own, or raises the one it has. */
  popOut: (thread: string, part?: "browser") => boolean;
  /** Closes the window of a thread, or of "browser:" and a thread, and raises the main window. */
  popIn: (thread: string) => boolean;
  showMainWindow: () => boolean;
  respond: (id: string, requestId: string, reply: AgentReply) => boolean;
  /** Answers a request for secrets by name. The agent gets a private file for each. */
  respondSecret: (id: string, requestId: string, values: Record<string, string>) => boolean;
  /** Where the page loads the host's copy of an attached file from. */
  attachmentFile: (path: string) => PreviewFile;
  /** Shows that copy in the file manager. Desktop only. */
  revealAttachment: (path: string) => boolean;
  /**
   * Sends a message into the turn this thread is running. False when no turn runs, it has
   * ended its last reply, or its provider reads nothing mid-turn: the message was not sent.
   */
  steer: (id: string, message: SteerMessage) => boolean;
  cancel: (id: string) => boolean;
  /** Ends a command that the agent of this thread left running. */
  stopCommand: (id: string, command: string) => boolean;
  /** The last part of what such a command wrote. */
  leftOutput: (id: string, command: string) => string;
};
