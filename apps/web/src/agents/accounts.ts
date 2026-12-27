import { readCliEffect } from "./probes";
import { usePreferences } from "../settings/context";
import { useMemo, useSyncExternalStore } from "react";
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
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { runtime } from "../app/api";
import { callEffect, HostError } from "../app/transport";
import { forgetModels, reloadModels } from "../chat/useModels";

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
let issued = 0;
let published = 0;
const check = (refresh?: "manual" | "background") =>
  Effect.gen(function* () {
    // A background update can take minutes. Read the accounts after it finishes so an
    // earlier snapshot cannot undo an edit that completed in the meantime.
    const providers = yield* refresh
      ? callEffect("checkProviders", refresh)
      : callEffect("checkProviders");
    const ticket = ++issued;
    const entries = yield* callEffect("accounts");
    if (ticket > published) {
      published = ticket;
      showAccounts({ providers, accounts: entries });
    }
  });
const checkAccountsEffect = check();
export const checkAccounts = () => runtime.runPromise(checkAccountsEffect);
export const refreshAccounts = (mode: "manual" | "background") =>
  check(mode).pipe(
    Effect.andThen(Effect.sync(reloadModels)),
    Effect.andThen(
      Effect.suspend(() =>
        Effect.forEach(
          accounts.filter((a) => a.enabled),
          (account) => readCliEffect(account.id),
          { concurrency: 4, discard: true },
        ),
      ),
    ),
  );

// Read the latest account only after the previous edit has been acknowledged.
const saves = Semaphore.makeUnsafe(1);
const looks: (keyof AccountInput)[] = ["name", "color"];
export const changeAccount = (id: string, patch: Partial<AccountInput>) =>
  runtime.runPromise(
    saves.withPermit(
      Effect.gen(function* () {
        const account = accounts.find((item) => item.id === id);
        if (!account) return yield* Effect.fail(new HostError("This account no longer exists."));
        const { installed: _, ready: __, ...saved } = account;
        yield* callEffect("saveAccount", { ...saved, ...patch });
        if (Object.keys(patch).some((key) => !looks.includes(key as keyof AccountInput)))
          forgetModels(id);
        yield* checkAccountsEffect;
      }),
    ),
  );
/** Resolves with the ID the host gave the account. */
export const addAccount = (input: AccountInput) =>
  runtime.runPromise(
    saves.withPermit(
      Effect.gen(function* () {
        const entries = yield* callEffect("saveAccount", input);
        yield* checkAccountsEffect;
        return entries.find(({ provider, name }) => provider === input.provider && name === input.name)!
          .id;
      }),
    ),
  );
export function useAccounts() {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => accounts,
  );
}

export function useProjectAccounts() {
  const list = useAccounts();
  const { providerOverrides } = usePreferences();
  return useMemo(
    () =>
      list.map((account) => {
        const enabled = providerOverrides[account.id];
        return enabled === undefined || enabled === account.enabled
          ? account
          : { ...account, enabled, ready: enabled && account.installed };
      }),
    [list, providerOverrides],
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
