import { accessModes, type Access } from "../../../../packages/agents/access";
import type { Provider } from "../../../../packages/protocol";

// The words of apps/workbench/chat/permissions.ts, which comes with the workbench's icons.
const modes: Record<Access, { title: string; codex: string; claude: string }> = {
  "approval-required": {
    title: "Supervised",
    codex: "Codex can't ask for approval here. It only reads and declines changes.",
    claude: "Ask before file changes and before commands that change anything.",
  },
  "auto-accept-edits": {
    title: "Auto-accept edits",
    codex: "Edits and sandboxed commands run. Codex can't ask and declines the rest.",
    claude: "Edits and file commands such as rm and mv run. Other commands ask first.",
  },
  auto: {
    title: "Auto",
    codex: "Supported providers approve routine actions; others still ask.",
    claude: "Supported providers approve routine actions; others still ask.",
  },
  "full-access": {
    title: "Full access",
    codex: "Allow commands and edits without prompts.",
    claude: "Allow commands and edits without prompts.",
  },
};
export const accessTitle = (access: Access) => modes[access].title;
export const accessChoices = (provider: Provider) =>
  accessModes.map((value) => ({ value, title: modes[value].title, detail: modes[value][provider] }));
