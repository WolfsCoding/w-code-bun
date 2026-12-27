import { useEffect } from "react";
import type { CliInfo } from "@w-code/agents/clis";
import { allowsProvider, type Policy } from "@w-code/policy";
import type { ShownAccount } from "../agents/accounts";
import { readCli, useHealthSnapshot } from "../agents/probes";
import { notAllowed, usePolicy } from "../policy/Managed";

/** What was changed about how the account starts, so a surprising thread can be explained. */
export function changes({ binary, args, env, home }: ShownAccount) {
  return [
    binary,
    home,
    args.length && `${args.length} argument${args.length === 1 ? "" : "s"}`,
    env.length && `${env.length} variable${env.length === 1 ? "" : "s"}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function Status({ account: { enabled, installed, provider } }: { account: ShownAccount }) {
  const policy = usePolicy();
  if (!allowsProvider(policy, provider)) return <span>{notAllowed(policy!)}</span>;
  if (!enabled) return <span>Off. No thread can use it.</span>;
  return (
    <span className={installed ? "pref-found" : ""}>{installed ? "CLI detected" : "CLI not found"}</span>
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
  if (!enabled) return { headline: "Off", tone: "none" };
  if (!installed) return { headline: "Not installed", tone: "warning" };
  if (!info) return { headline: "Checking provider status", tone: "none" };
  if (info.signedIn === false) return { headline: "Not signed in", tone: "warning" };
  return { headline: info.signedIn ? "Signed in" : "Ready", tone: "good" };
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
