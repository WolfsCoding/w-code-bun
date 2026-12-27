import type { RunAccess } from "./access";
import type { AgentOptions } from "./agentOptions";
import type { AgentTask, ToolStep } from "./activity";
import type { Model } from "./catalog";
import type { CliSetup } from "./clis";
import type { Launch } from "./launch";
import type { ServersForTurn } from "./mcp";
import type { Provider } from "./providers";
import type { AgentReply, AgentRequest } from "./requests";
import type { StepPatches } from "./stepPatches";
import type { TokenUsage } from "./usage";

/** How full the model's context window is after its last answer, in tokens. */
export type ContextUsage = {
  used: number;
  window?: number;
  /** How long the provider keeps the conversation in its cache, in milliseconds. */
  cache?: number;
};
/** The allowance that ran out, where the provider names it, and when it is back. */
export type LimitHit = { window?: string; resetsAt?: number };
export type AgentGoal = {
  objective: string;
  status: "active" | "paused" | "blocked" | "usageLimited" | "budgetLimited" | "complete";
};
/** An agent that the thread's agent started. Its steps and text carry its `id` as `agent`. */
export type Subagent = {
  id: string;
  /** The step that started it. */
  step?: string;
  /** The subagent that started it. Absent when the thread's own agent did. */
  parent?: string;
  name?: string;
  task?: string;
  status: "running" | "completed" | "failed" | "interrupted";
  /** What it reported back at its end. */
  report?: string;
};
export type AgentEvent =
  | { type: "text"; value: string; startsMessage?: true; commentary?: true }
  | { type: "status" | "session" | "resolved" | "cursor"; value: string }
  /** A step of a subagent has `agent` set. */
  | { type: "tool"; value: ToolStep }
  /**
   * What a running command printed since the last one, or with `whole` all of it so far. Only
   * pages that show the command get it. It is no part of the turn.
   */
  | { type: "output"; step: string; value: string; whole?: true }
  /** What a finished tool call changed. The journal keeps it, and pages ask for it. */
  | { type: "patches"; value: StepPatches }
  | { type: "approval" | "input"; value: AgentRequest }
  /** `held` is what a rewound session had used before the turn, when `value` is its total. */
  | { type: "usage"; value: TokenUsage; held?: TokenUsage }
  | { type: "context"; value: ContextUsage }
  /** The agent's whole task list, whenever it changes. */
  | { type: "tasks"; value: AgentTask[] }
  /** What Codex works towards over several turns, whenever that changes. Null once it is cleared. */
  | { type: "goal"; value: AgentGoal | null }
  /** The turn stopped at a usage limit. It fails right after. */
  | { type: "limit"; value: LimitHit }
  /** Sent again whenever something about the subagent changes. */
  | { type: "subagent"; value: Subagent }
  /** One message of a subagent. */
  | { type: "subagentText"; agent: string; value: string };
export type Emit = (event: AgentEvent) => void;
/** A command the agent left running. It lives as long as the process of the agent. */
export type BackgroundCommand = {
  /** The name the agent knows it by. */
  id: string;
  /** The step that started it. */
  step?: string;
  command?: string;
  description?: string;
  /** Claude wakes for each line it writes, not only for its end. */
  monitor?: true;
  started: number;
};
/** What a turn needs when the process of the one before it goes on. */
export type NextTurn = Pick<RunInput, "signal" | "images" | "ask" | "steering"> & {
  /** Absent for a turn the agent began by itself. */
  prompt?: string;
  called?: ServersForTurn["called"];
};
/** The process of an agent while it holds commands. A stopped turn ends it with all of them. */
export type AgentProcess = {
  /** Works through a further turn, as `AgentProvider.run` does. */
  run(turn: NextTurn, emit: Emit): Promise<void>;
  stop(command: string): void;
  /** The last part of what the command wrote. */
  output(command: string): Promise<string>;
  /** Ends the process and its commands. Not to be called from a callback of `Background`. */
  close(): void;
};
/**
 * Lets the process of a turn outlive it for the commands it left running. Without this, a turn
 * takes them along when it ends.
 */
export type Background = {
  opened(process: AgentProcess): void;
  changed(commands: BackgroundCommand[]): void;
  /** Whether the turn stays open until this command ended. */
  awaits(command: string): boolean;
  /** Called right before `run` settles when the process stays. */
  rests(): void;
  /** The agent wants a turn because of `news`. It waits for `AgentProcess.run`. */
  woke(news: string): void;
  /** The process takes no further turn, and has no commands. */
  ended(): void;
};
/** Resolves to false when the turn no longer reads messages. */
export type Steer = (prompt: string, images?: string[]) => boolean | Promise<boolean>;
export type RunInput = {
  /** Shared only within one host, with separate launch settings per account. */
  codexPool?: { pool: import("./codexPool").CodexPool; account: string };
  backgroundCompactionEnabled?: boolean;
  provider: Provider;
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  /** What the thread chose of the options its model lists. Only for ACP agents. */
  agentOptions?: AgentOptions;
  /** One of the speeds the model lists, or `STANDARD`. Without it the CLI decides. */
  speed?: string;
  /** Claude plans the work as workflows of many agents. Only in Full access. */
  ultracode?: boolean;
  sessionId?: string;
  /** Continue `sessionId` in a new session with its history. The session itself stays as it is. */
  forkSession?: boolean;
  /** Resume the session as it was after this point: a message of Claude's, or a turn of Codex. */
  resumeSessionAt?: string;
  signal: AbortSignal;
  images?: string[];
  /** Folders outside `cwd` that Claude's file tools may use. Codex reads them without being told. */
  folders?: string[];
  /** Folders outside `cwd` that are part of the project, so the agent works in them too. */
  tracked?: string[];
  ask?: (request: AgentRequest) => Promise<AgentReply>;
  /**
   * Called with a way to send the running turn a further message, and with nothing once the
   * turn takes none. A provider that cannot be steered never calls it.
   */
  steering?: (steer?: Steer) => void;
  access: RunAccess;
  mcp?: ServersForTurn;
  /**
   * The folder with the skills the user has in W Code. Claude and Codex then get neither servers
   * nor skills from the user's own setup of them.
   */
  skills?: string;
  background?: Background;
  /**
   * The thread this turn belongs to. An agent that cannot open a session again then waits for its
   * next turn, until `endKept`.
   */
  thread?: string;
};

/** Something the agent runs for a message that starts with "/" and this name. */
export type AgentCommand = {
  name: string;
  description?: string;
  /** What may follow the name, such as "[files]". */
  hint?: string;
  /** Set for a skill, which the agent can also start by itself. */
  skill?: true;
};
export type CommandScope = Pick<RunInput, "cwd" | "access" | "signal" | "skills">;

/**
 * What the host needs from an agent. The host knows no provider by name: it looks one up in
 * `agents` and passes every turn through `run`.
 *
 * `run` works through one turn. It holds the agent to `input.access`, puts what the mode leaves
 * open to `input.ask`, and emits a `session` to resume the thread by. It resolves after a
 * `status` of "done", and rejects when the turn failed or `input.signal` stopped it. No process
 * it started may outlive it, but for the commands it reported to `input.background` and the
 * process kept for `input.thread`.
 *
 * A provider can have several accounts. Each call gets the `launch` of one: its program, and the
 * arguments and environment that belong to it. Whatever the CLI keeps on disk is read from the
 * folder that environment names.
 */
export type AgentProvider = {
  /** The command to find on PATH. Without it the provider is shown as not installed. */
  command: string;
  /** How Settings installs, signs in to and updates the CLI. */
  cli: CliSetup;
  run(input: RunInput, emit: Emit, launch: Launch): Promise<void>;
  /** What the model picker offers. Sends no message. An ACP agent only tells it in a new session. */
  models(launch: Launch): Promise<Model[]>;
  /** The agent's own commands and skills in a folder. Starts no turn, hook or MCP server. */
  commands?(scope: CommandScope, launch: Launch): Promise<AgentCommand[]>;
  /** The sign-ins the agent itself names, for one whose commands are not known. */
  signIns?(launch: Launch, signal: AbortSignal): Promise<{ id: string; name: string }[]>;
  /** Goes through one of them. The agent opens the browser, and `heard` gets what it says. */
  signIn?(launch: Launch, id: string, signal: AbortSignal, heard: (text: string) => void): Promise<void>;
  /** Set when `usage` holds what the whole session used so far, not what the turn used. */
  sessionUsage?: true;
};
