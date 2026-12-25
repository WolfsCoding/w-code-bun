import {
  accountId,
  accountName,
  refOf,
  type AccountEntry,
  type AccountRef,
} from "@w-code/agents/accounts";
import { cliProviders, providerInfo, type Provider } from "@w-code/agents/providers";

/** The arguments that say who works on a thread or task. */
export const targetFields = {
  provider: { type: "string", enum: cliProviders, description: "Default: the same as yours." },
  account: {
    type: "string",
    maxLength: 60,
    description:
      "An account from list_models. It names its provider too, and is the only way to an agent the user added. Default: yours, or the first one of `provider`.",
  },
} as const;
type Wanted = { provider?: Provider; account?: string };

const isReady = (entry: AccountEntry) => entry.enabled && entry.installed;

/** The account a run gets, and whether the caller's model and reasoning level fit it. */
export function pickTarget(
  { provider, account }: Wanted,
  caller: AccountRef,
  entries: AccountEntry[],
): AccountRef & { inherits: boolean } {
  const own = accountId(caller);
  const id = account ?? (provider && provider !== caller.provider ? provider : own);
  if (id === own && (!provider || provider === caller.provider))
    return { provider: caller.provider, account: caller.account, inherits: true };
  const entry = entries.find((item) => item.id === id);
  if (!entry || (provider && provider !== entry.provider))
    throw Error("Unknown account. Use one from list_models.");
  if (!isReady(entry))
    throw Error(`${accountName(entry)} is ${entry.enabled ? "not installed" : "turned off"}.`);
  const inherits = entry.provider === caller.provider && !providerInfo[entry.provider].custom;
  return { ...refOf(entry), inherits };
}

/** Whether the run goes to an agent that nothing holds to its permission mode, from one that is held. */
export function leavesControl({ account }: Wanted, caller: AccountRef, entries: AccountEntry[]) {
  const entry = entries.find((item) => item.id === account);
  return !!entry && !!providerInfo[entry.provider].custom && entry.id !== accountId(caller);
}

/** What list_models shows of the accounts a run can go to. */
export const listTargets = <M>(
  { provider, account }: Wanted,
  entries: AccountEntry[],
  models: (ref: AccountRef) => Promise<M[]>,
) =>
  Promise.all(
    entries
      .filter((entry) => isReady(entry) && (provider ?? entry.provider) === entry.provider)
      .filter((entry) => (account ?? entry.id) === entry.id)
      .map(async (entry) => ({
        account: entry.id,
        provider: entry.provider,
        name: accountName(entry),
        models: await models(refOf(entry)),
      })),
  );
