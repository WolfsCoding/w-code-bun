import { useSyncExternalStore } from "react";
import {
  accountId,
  accountName,
  firstAccount,
  type AccountEntry,
  type AccountRef,
} from "../../../packages/agents/accounts";
import { cliProviders, providerNames } from "../../../packages/agents/providers";
import type { Info } from "../../../packages/protocol";
import { call } from "../app/api";

type Found = Pick<Info, "providers" | "accounts">;
/** `ready` is whether a thread can run on the account: it is on and its CLI was found. */
export type ShownAccount = AccountEntry & { ready: boolean };

// A host from before accounts lists none. It has the first one of each provider.
export const listAccounts = ({ providers, accounts }: Found): ShownAccount[] =>
  (
    accounts ?? cliProviders.map((id) => ({ ...firstAccount(id), installed: providers[id] === true }))
  ).map((account) => ({
    ...account,
    ready:
      account.id === account.provider
        ? providers[account.provider] === true
        : account.enabled && account.installed,
  }));

let accounts: ShownAccount[] = [];
const listeners = new Set<() => void>();
export function setAccounts(list: ShownAccount[]) {
  accounts = list;
  for (const notify of listeners) notify();
}
export const showAccounts = (found: Found) => setAccounts(listAccounts(found));
/** Looks for the CLIs again. */
export async function checkAccounts() {
  const [providers, accounts] = await Promise.all([call("checkProviders"), call("accounts")]);
  showAccounts({ providers, accounts });
}
export function useAccounts() {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => accounts,
  );
}

export const findAccount = (list: readonly ShownAccount[], ref: AccountRef) =>
  list.find((account) => account.id === accountId(ref));
export function accountLabel(list: readonly ShownAccount[], ref: AccountRef) {
  const account = findAccount(list, ref);
  return account ? accountName(account) : providerNames[ref.provider] + " (removed account)";
}
/** Why a thread cannot run on the account, or nothing when it can. */
export function accountTrouble(list: readonly ShownAccount[], ref: AccountRef) {
  const account = findAccount(list, ref);
  if (account?.ready) return;
  const name = accountLabel(list, ref);
  if (!account) return "The account of this thread was removed. Select another one.";
  if (!account.enabled) return `${name} is turned off. Turn it on in Settings or select another agent.`;
  return `${name} CLI not found. Install it under Settings → Providers or select another provider.`;
}
