import { accountId, accountName, type AccountRef } from "../../../../packages/agents/accounts";
import { providerNames } from "../../../../packages/agents/providers";
import { ownPriceOf } from "../../../../packages/preferences/prices";
import type {
  Info,
  ProviderLimits,
  ResetCredits,
  ResetOutcome,
  SourceLimits,
  UsageWindow,
} from "../../../../packages/protocol";
import { entries, plural, wait } from "../../../workbench/usage/model";
import type { Session } from "./session";

/** An account's windows, from its CLI or from a source the user added. Only a CLI's has resets. */
export type Report = {
  id: string;
  name: string;
  source?: string;
  windows: UsageWindow[];
  error?: string;
  ref?: AccountRef;
  resets?: ResetCredits | "unread";
};
export function reportsOf(
  limits: ProviderLimits[],
  sources: SourceLimits[],
  accounts: Info["accounts"] = [],
): Report[] {
  const own = limits.flatMap((item): Report[] => {
    const account = accounts.find(({ id }) => id === accountId(item));
    // The last read can still hold an account that was turned off since.
    if (account?.enabled === false) return [];
    const { provider } = item;
    const ref = { provider, ...(item.account !== undefined && { account: item.account }) };
    const name = account ? accountName(account) : providerNames[provider];
    const report = { id: accountId(item), name, ref };
    return [
      "windows" in item
        ? { ...report, windows: item.windows, resets: item.resets }
        : { ...report, windows: [], error: item.error },
    ];
  });
  const added = sources.flatMap((source): Report[] =>
    "error" in source
      ? [{ id: source.id, name: source.label, windows: [], error: source.error }]
      : source.accounts.map((account) => ({
          windows: [],
          ...account,
          ...{ id: source.id + " " + account.id, name: account.label, source: source.label },
        })),
  );
  return [...own, ...added];
}

/** A banked reset, with what using it does. */
export type Credit = { ref: AccountRef; option?: string; title: string; text: string };
export function creditsOf({ ref, name, resets }: Report, now: number): Credit[] {
  if (!ref || !resets || resets === "unread" || !resets.count) return [];
  const line = (expiresAt: number | undefined, ...parts: string[]) => {
    const expires = expiresAt && wait(expiresAt, now);
    return [...parts, ...(expires ? ["expires in " + expires] : [])].join(" · ");
  };
  if (resets.options)
    return resets.options.map(({ id, label, description, count, expiresAt }) => ({
      ...{ ref, option: id, title: line(expiresAt, label, count + " left") },
      text: `${label}: ${description} This cannot be undone.`,
    }));
  const text = `This uses one credit of your ${name} account and clears its current windows. It cannot be undone.`;
  return [{ ref, title: line(resets.expiresAt, plural(resets.count, "reset") + " banked"), text }];
}
export const outcomes: Record<ResetOutcome, string> = {
  reset: "Reset applied. Your windows have cleared.",
  nothingToReset: "Nothing to reset right now.",
  noCredit: "No reset credit left.",
  alreadyRedeemed: "That credit was already used.",
};

/** What was used on a computer, with the prices of the models. */
export async function readUsage(session: Session) {
  const [records, logged] = await Promise.all([session.call("usage"), session.call("loggedUsage")]);
  const { threads } = session.get();
  const all = entries(records, threads, logged);
  const models = [...new Set(all.map(({ model }) => model))];
  const listed = await session.call("modelPrices", models);
  const { modelPrices } = session.preferencesOf("");
  const own = models.flatMap((model) => {
    const price = ownPriceOf(modelPrices, model);
    return price ? [[model, price] as const] : [];
  });
  return { all, now: Date.now(), prices: { ...listed, ...Object.fromEntries(own) } };
}
