import { Lock, PenLine, ShieldCheck, ShieldOff, type LucideIcon } from "lucide-react";
import { accessModes, type Access } from "../../../packages/agents/access";
import { providerInfo } from "../../../packages/agents/providers";
import type { Provider } from "../../../packages/protocol";

// Labels, descriptions and icons of T3 Code's runtimeModeConfig.ts.
export const permissionModes: Record<Access, { label: string; description: string; icon: LucideIcon }> =
  {
    "approval-required": {
      label: "Supervised",
      description: "Ask before commands and file changes.",
      icon: Lock,
    },
    "auto-accept-edits": {
      label: "Auto-accept edits",
      description: "Auto-approve edits, ask before other actions.",
      icon: PenLine,
    },
    auto: {
      label: "Auto",
      description: "Supported providers approve routine actions; others still ask.",
      icon: ShieldCheck,
    },
    "full-access": {
      label: "Full access",
      description: "Allow commands and edits without prompts.",
      icon: ShieldOff,
    },
  };
export const permissionLabels = Object.fromEntries(
  accessModes.map((mode) => [mode, permissionModes[mode].label]),
);

const codexLimits: Partial<Record<Access, string>> = {
  "approval-required": "Ask before file changes and before commands that change anything.",
  "auto-accept-edits": "Edits and sandboxed commands run. Commands that need more ask first.",
};
// Claude Code runs read-only commands unasked, and its acceptEdits mode covers file commands too.
const claudeLimits: Partial<Record<Access, string>> = {
  "approval-required": "Ask before file changes and before commands that change anything.",
  "auto-accept-edits": "Edits and file commands such as rm and mv run. Other commands ask first.",
};
const limitsOf: Partial<Record<Provider, typeof codexLimits>> = {
  codex: codexLimits,
  claude: claudeLimits,
  acp: { "approval-required": "Answer what the agent asks before it acts." },
};
// Codex and Claude Code run programs of their own, which no mode but Full access could hold back.
const ownRules = "Hooks and allow rules in the agent's own settings still apply in this mode.";
// The popup keeps two lines for each of these.
const off: Record<Provider, string> = {
  codex: "Hooks, plugins, apps and notify commands of your Codex setup are off in this mode.",
  claude: "Hooks, /goal and this project's own MCP servers are off in this mode.",
  antigravity: ownRules,
  kiro: ownRules,
  fx: ownRules,
  opencode: "Starts no subagents. OpenCode's plugins and what you always allowed in it still apply.",
  grok: ownRules,
  acp: "The agent decides what it asks about. W Code Bun can't hold it to this mode.",
};
export function permissionOptions(provider: Provider) {
  const limits = limitsOf[provider] ?? {};
  const held = accessModes.filter((mode) => providerInfo[provider].modes.includes(mode));
  return held.map((mode) => ({
    mode,
    ...permissionModes[mode],
    description: limits[mode] || permissionModes[mode].description,
    off: mode === "full-access" ? undefined : off[provider],
  }));
}
