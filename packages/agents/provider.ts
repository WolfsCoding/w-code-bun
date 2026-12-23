import type { RunAccess } from "./access";
import type { ToolStep } from "./activity";
import type { Model } from "./catalog";
import type { ServersForTurn } from "./mcp";
import type { Provider } from "./providers";
import type { AgentReply, AgentRequest } from "./requests";
import type { TokenUsage } from "./usage";

export type AgentEvent =
  | { type: "text"; value: string; startsMessage?: true; commentary?: true }
  | { type: "status" | "session" | "resolved" | "cursor"; value: string }
  | { type: "tool"; value: ToolStep }
  | { type: "approval" | "input"; value: AgentRequest }
  | { type: "usage"; value: TokenUsage };
export type Emit = (event: AgentEvent) => void;
/** False when the turn no longer reads messages. */
export type Steer = (prompt: string, images?: string[]) => boolean;
export type RunInput = {
  provider: Provider;
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  sessionId?: string;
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
};

/**
 * What the host needs from an agent. The host knows no provider by name: it looks one up in
 * `agents` and passes every turn through `run`.
 *
 * `run` works through one turn. It holds the agent to `input.access`, puts what the mode leaves
 * open to `input.ask`, and emits a `session` to resume the thread by. It resolves after a
 * `status` of "done", and rejects when the turn failed or `input.signal` stopped it. No process
 * it started may outlive it.
 */
export type AgentProvider = {
  /** The command to find on PATH. Without it the provider is shown as not installed. */
  command: string;
  run(input: RunInput, emit: Emit, executable: string[]): Promise<void>;
  /** What the model picker offers. Sends no message and opens no session. */
  models(): Promise<Model[]>;
  /** Set when `usage` holds what the whole session used so far, not what the turn used. */
  sessionUsage?: true;
};
