// Browser-safe: the workbench imports this file directly.
import { accessModes, type Access, type RunAccess } from "./access";

export const providerIds = [
  "codex",
  "claude",
  "antigravity",
  "kiro",
  "fx",
  "opencode",
  "grok",
  "acp",
] as const;
export type Provider = (typeof providerIds)[number];

type ProviderInfo = {
  name: string;
  /** The modes the provider can really hold its agent to. No other one is offered or run. */
  modes: readonly RunAccess[];
  /** Names the folder of the CLI's sign-in and settings. Without it the CLI has one account. */
  homeVariable?: string;
  /** Sign-ins a CLI takes from the app's own environment. Only its first account gets them. */
  credentials?: readonly string[];
  /** A session can be continued in a copy, which leaves the original as it is. */
  forks?: true;
  /**
   * A session can be resumed as it was after an earlier turn: any turn, or only one that completed,
   * because a stopped one can end in a tool call without an answer.
   */
  rewinds?: "any" | "completed";
  /** Off until the user turns it on. */
  optional?: true;
  /** Has no CLI of its own. Each account is an agent the user names a program for. */
  custom?: true;
};
const everyMode = [...accessModes, "read-only"] as const;
export const providerInfo: Record<Provider, ProviderInfo> = {
  codex: {
    name: "Codex",
    modes: everyMode,
    homeVariable: "CODEX_HOME",
    forks: true,
    rewinds: "any",
    credentials: ["CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "OPENAI_API_KEY"],
  },
  claude: {
    name: "Claude Code",
    modes: everyMode,
    homeVariable: "CLAUDE_CONFIG_DIR",
    forks: true,
    rewinds: "completed",
    credentials: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"],
  },
  antigravity: {
    name: "Antigravity",
    modes: ["approval-required", "auto", "full-access"],
    optional: true,
  },
  kiro: { name: "Kiro", modes: ["approval-required", "full-access"], optional: true },
  fx: { name: "fx", modes: ["approval-required", "auto", "full-access"], optional: true },
  opencode: { name: "OpenCode", modes: ["approval-required", "full-access"], optional: true },
  grok: {
    name: "Grok Build",
    modes: ["approval-required", "auto", "full-access"],
    homeVariable: "GROK_HOME",
    credentials: ["XAI_API_KEY"],
    optional: true,
  },
  // Nothing about an unknown agent can be enforced, and the permission menu says so.
  acp: { name: "ACP agent", modes: ["approval-required", "full-access"], custom: true },
};
export const providerNames = Object.fromEntries(
  providerIds.map((id) => [id, providerInfo[id].name]),
) as Record<Provider, string>;
/** The providers that have a first account. */
export const cliProviders = providerIds.filter((id) => !providerInfo[id].custom);

/** Which providers were found. One that is missing here was not. */
export type Found = Partial<Record<Provider, boolean>>;

export function isProvider(value: unknown): value is Provider {
  return providerIds.includes(value as Provider);
}

/** Whether the provider can resume its session as it was after a turn that ended like this. */
export function canResumeAt(provider: Provider, status: string) {
  const { rewinds } = providerInfo[provider];
  return rewinds === "any" ? status !== "running" : !!rewinds && status === "completed";
}

/** The mode a thread keeps with this provider. Supervised stands in for one it cannot hold. */
export const heldAccess = (provider: Provider, access: Access): Access =>
  providerInfo[provider].modes.includes(access) ? access : "approval-required";
