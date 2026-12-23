// Browser-safe: the workbench imports this file directly.
export const providerIds = ["codex", "claude"] as const;
export type Provider = (typeof providerIds)[number];
export const providerNames: Record<Provider, string> = { codex: "Codex", claude: "Claude Code" };

export function isProvider(value: unknown): value is Provider {
  return providerIds.includes(value as Provider);
}
