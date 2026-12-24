import type { RunAccess } from "./access";
import type { AgentOptions } from "./agentOptions";
import type { ToolStep } from "./activity";
import type { Model } from "./catalog";
import type { CliSetup } from "./clis";
import type { Launch } from "./launch";
import type { ServersForTurn } from "./mcp";
import type { Provider } from "./providers";
import type { AgentReply, AgentRequest } from "./requests";
import type { TokenUsage } from "./usage";

/** How full the model's context window is after its last answer, in tokens. */
export type ContextUsage = { used: number; window?: number };
/** The allowance that ran out, where the provider names it, and when it is back. */
export type LimitHit = { window?: string; resetsAt?: number };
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
  | { type: "approval" | "input"; value: AgentRequest }
  | { type: "usage"; value: TokenUsage }
  | { type: "context"; value: ContextUsage }
  /** The turn stopped at a usage limit. It fails right after. */
  | { type: "limit"; value: LimitHit }
  /** Sent again whenever something about the subagent changes. */
  | { type: "subagent"; value: Subagent }
  /** One message of a subagent. */
  | { type: "subagentText"; agent: string; value: string };
export type Emit = (event: AgentEvent) => void;
/** Resolves to false when the turn no longer reads messages. */
export type Steer = (prompt: string, images?: string[]) => boolean | Promise<boolean>;
export type RunInput = {
  provider: Provider;
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  /** What the thread chose of the options its model lists. Only for ACP agents. */
  agentOptions?: AgentOptions;
  sessionId?: string;
  /** Continue `sessionId` in a new session with its history. The session itself stays as it is. */
  forkSession?: boolean;
  /** Claude only. Resume the session as it was after this assistant message. */
  resumeSessionAt?: string;
  signal: AbortSignal;
  images?: string[];
  /** Folders outside `cwd` that Claude's file tools may use. Codex reads them without being told. */
  folders?: string[];
  ask?: (request: AgentRequest) => Promise<AgentReply>;
  /**
   * Called with a way to send the running turn a further message, and with nothing once the
   * turn takes none. A provider that cannot be steered never calls it.
   */
  steering?: (steer?: Steer) => void;
  access: RunAccess;
  mcp?: ServersForTurn;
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
export type CommandScope = Pick<RunInput, "cwd" | "access" | "signal">;

/**
 * What the host needs from an agent. The host knows no provider by name: it looks one up in
 * `agents` and passes every turn through `run`.
 *
 * `run` works through one turn. It holds the agent to `input.access`, puts what the mode leaves
 * open to `input.ask`, and emits a `session` to resume the thread by. It resolves after a
 * `status` of "done", and rejects when the turn failed or `input.signal` stopped it. No process
 * it started may outlive it, but for the one kept for `input.thread`.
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
