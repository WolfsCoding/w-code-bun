import { useEffect } from "react";
import type { CliInfo } from "@w-code/agents/clis";
import { allowsProvider, type Policy } from "@w-code/policy";
import type { ShownAccount } from "../agents/accounts";
import { readCli, useHealthSnapshot } from "../agents/probes";
import { counted, t } from "../i18n";
import { notAllowed, usePolicy } from "../policy/Managed";

/** What was changed about how the account starts, so a surprising thread can be explained. */
export function changes({ binary, args, env, home }: ShownAccount) {
  return [
    binary,
    home,
    args.length && counted(args.length, "{count} argument", "{count} arguments"),
    env.length && counted(env.length, "{count} variable", "{count} variables"),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function Status({ account: { enabled, installed, provider } }: { account: ShownAccount }) {
  const policy = usePolicy();
  if (!allowsProvider(policy, provider)) return <span>{notAllowed(policy!)}</span>;
  if (!enabled) return <span>{t("Off. No thread can use it.")}</span>;
  return (
    <span className={installed ? "pref-found" : ""}>
      {installed ? t("CLI detected") : t("CLI not found")}
    </span>
  );
}

type Summary = { headline: string; tone: "good" | "warning" | "none" };
/** The state of an account in a few words, after T3 Code's getProviderSummary. */
export function summary(
  { enabled, installed, provider }: ShownAccount,
  info: CliInfo | undefined,
  policy: Policy | undefined,
): Summary {
  if (!allowsProvider(policy, provider)) return { headline: notAllowed(policy!), tone: "none" };
  if (!enabled) return { headline: t("Off"), tone: "none" };
  if (!installed) return { headline: t("Not installed"), tone: "warning" };
  if (!info) return { headline: t("Checking provider status"), tone: "none" };
  if (info.signedIn === false) return { headline: t("Not signed in"), tone: "warning" };
  return { headline: info.signedIn ? t("Signed in") : t("Ready"), tone: "good" };
}
export const versionLabel = (version: string) => (/^\d/.test(version) ? "v" + version : version);

/** Share probes with the composer and background refresh. */
export function useCliInfos(accounts: ShownAccount[]) {
  const health = useHealthSnapshot();
  const enabled = accounts.filter((account) => account.enabled);
  const asked = JSON.stringify(
    enabled.map(({ id, installed, binary, home, args, env, managedCodex }) => [
      id,
      installed,
      binary,
      home,
      args,
      env,
      managedCodex,
    ]),
  );
  useEffect(() => {
    for (const account of enabled) void readCli(account.id);
  }, [asked]);
  const infos: Record<string, CliInfo | undefined> = {};
  let checked = 0;
  for (const { id } of enabled) {
    const status = health.get(id);
    if (!status) continue;
    infos[id] = status.info ?? { actions: [] };
    checked = Math.max(checked, status.at);
  }
  return { infos, checked, load: readCli };
}
