import { useSyncExternalStore } from "react";
import {
  accountId,
  accountName,
  firstAccount,
  type AccountEntry,
  type AccountInput,
  type AccountRef,
} from "@w-code/agents/accounts";
import { cliProviders, providerNames } from "@w-code/agents/providers";
import type { Info } from "@w-code/contracts";
import { call } from "../app/api";
import { forgetModels } from "../chat/useModels";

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

// Each save starts from what the one before it left, so two quick changes both stay.
let saves: Promise<unknown> = Promise.resolve();
function inTurn<Result>(work: () => Promise<Result>) {
  const done = saves.then(work);
  saves = done.catch(() => {});
  return done;
}
const looks: (keyof AccountInput)[] = ["name", "color"];
export const changeAccount = (id: string, patch: Partial<AccountInput>) =>
  inTurn(async () => {
    const account = accounts.find((item) => item.id === id);
    if (!account) throw Error("This account no longer exists.");
    const { installed: _, ready: __, ...saved } = account;
    await call("saveAccount", { ...saved, ...patch });
    if (Object.keys(patch).some((key) => !looks.includes(key as keyof AccountInput))) forgetModels(id);
    await checkAccounts();
  });
/** Resolves with the ID the host gave the account. */
export const addAccount = (input: AccountInput) =>
  inTurn(async () => {
    const entries = await call("saveAccount", input);
    await checkAccounts();
    return entries.find(({ provider, name }) => provider === input.provider && name === input.name)!.id;
  });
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
