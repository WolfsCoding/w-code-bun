import { accountName } from "../../../../packages/agents/accounts";
import { accessModes, type Access } from "../../../../packages/agents/access";
import { providerInfo } from "../../../../packages/agents/providers";
import type { Info, Provider } from "../../../../packages/protocol";

// The words of apps/workbench/chat/permissions.ts, which comes with the workbench's icons.
type Words = { title: string; detail: string } & Partial<Record<Provider, string>>;
const asksFirst = "Ask before file changes and before commands that change anything.";
const modes: Record<Access, Words> = {
  "approval-required": {
    title: "Supervised",
    detail: "Ask before commands and file changes.",
    codex: asksFirst,
    claude: asksFirst,
    acp: "Answer what the agent asks before it acts.",
  },
  "auto-accept-edits": {
    title: "Auto-accept edits",
    detail: "Auto-approve edits, ask before other actions.",
    codex: "Edits and sandboxed commands run. Commands that need more ask first.",
    claude: "Edits and file commands such as rm and mv run. Other commands ask first.",
  },
  auto: {
    title: "Auto",
    detail: "Supported providers approve routine actions; others still ask.",
  },
  "full-access": { title: "Full access", detail: "Allow commands and edits without prompts." },
};
export const accessTitle = (access: Access) => modes[access].title;
export const accessChoices = (provider: Provider) =>
  accessModes
    .filter((mode) => providerInfo[provider].modes.includes(mode))
    .map((value) => ({
      value,
      title: modes[value].title,
      detail: modes[value][provider] ?? modes[value].detail,
    }));

/** The accounts a thread can be given, by ID. One that is turned off is left out. */
export const agentChoices = ({ accounts = [], providers }: Pick<Info, "accounts" | "providers">) =>
  accounts
    .filter(({ enabled }) => enabled)
    .map((account) => {
      const found = account.id === account.provider ? providers[account.provider] : account.installed;
      return {
        value: account.id,
        title: accountName(account),
        detail: found ? undefined : "Not found on this computer",
      };
    });
