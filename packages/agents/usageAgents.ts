// Browser-safe: the Usage page imports this file directly.
import { providerIds, providerNames, type Provider } from "./providers";

/**
 * The agents that keep a history on this computer which says what each request used. One that is
 * no provider of the app is still counted. A new one needs a reader in sessionLogs.ts, a name
 * here and an icon in assets.
 */
export const logAgents = ["claude", "codex", "antigravity", "opencode", "grok", "pi"] as const;
export type LogAgent = (typeof logAgents)[number];
export type UsageAgent = Provider | LogAgent;
export const usageAgents: readonly UsageAgent[] = [...new Set([...providerIds, ...logAgents])];
export const usageNames: Record<UsageAgent, string> = {
  ...providerNames,
  opencode: "OpenCode",
  grok: "Grok Build",
  pi: "Pi",
};
