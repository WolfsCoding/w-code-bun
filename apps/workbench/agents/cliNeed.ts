import type { CliInfo } from "../../../packages/agents/clis";
import { accountName } from "../../../packages/agents/accounts";
import type { Message } from "../../../packages/protocol";
import type { ShownAccount } from "./accounts";

/** What the thread's CLI needs before it can work, with the words of its button. */
export type CliNeed = { key: string; title: string; detail: string; button: string; blocks: boolean };

/** When the thread's last turn failed on its own: not by the user, and not at a usage limit. */
export function failedAt(messages: readonly Message[]) {
  const last = messages.at(-1);
  if (last?.role === "error" && !last.stoppedByUser && !last.limit) return last.createdAt;
}

/** `failed` is when the last turn failed. An update is only worth a notice then. */
export function cliNeed(
  account: ShownAccount,
  info: CliInfo | undefined,
  failed: number | undefined,
): CliNeed | undefined {
  const { id, enabled, ready } = account;
  const name = accountName(account);
  if (!enabled) return;
  if (!ready)
    return {
      key: id + " missing",
      title: `${name} is not installed`,
      detail: "Install it, or select another agent.",
      button: "Install…",
      blocks: true,
    };
  if (info?.signedIn === false)
    return {
      key: id + " signed out",
      title: `${name} is not signed in`,
      detail: "Sign in to use it here.",
      button: "Sign in…",
      blocks: false,
    };
  if (info?.latest && failed)
    return {
      key: id + " " + info.latest,
      title: `${name} ${info.version} is outdated`,
      detail: `The last turn failed. Version ${info.latest} may fix that.`,
      button: "Update…",
      blocks: false,
    };
}
