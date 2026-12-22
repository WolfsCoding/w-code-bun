import { Lock, PenLine, ShieldCheck, ShieldOff, type LucideIcon } from "lucide-react";
import { accessModes, type Access } from "../../../packages/agents/access";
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

// `codex exec` has nobody to ask, so Codex declines what these modes would ask about.
const codexLimits: Partial<Record<Access, string>> = {
  "approval-required": "Codex can't ask for approval here. It only reads and declines changes.",
  "auto-accept-edits": "Edits and sandboxed commands run. Codex can't ask and declines the rest.",
};
export function permissionOptions(provider: Provider) {
  return accessModes.map((mode) => ({
    mode,
    ...permissionModes[mode],
    description: (provider === "codex" && codexLimits[mode]) || permissionModes[mode].description,
  }));
}
