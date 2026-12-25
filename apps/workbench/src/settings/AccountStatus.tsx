import { useEffect, useRef, useState } from "react";
import type { CliInfo } from "@w-code/agents/clis";
import { allowsProvider, type Policy } from "@w-code/policy";
import type { ShownAccount } from "../agents/accounts";
import { call } from "../app/api";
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

/** Asks the CLI of every account that is on for its version and sign-in, again when `asks` rises. */
export function useCliInfos(accounts: ShownAccount[], asks: number) {
  const [infos, setInfos] = useState<Record<string, CliInfo>>({});
  const live = useRef(true);
  const show = (id: string, info: CliInfo) =>
    live.current && setInfos((all) => ({ ...all, [id]: info }));
  const load = (id: string) =>
    call("cliInfo", id).then(
      (info) => show(id, info),
      () => show(id, { actions: [] }), // The list still says whether the CLI was found.
    );
  const asked = JSON.stringify(
    accounts
      .filter(({ enabled }) => enabled)
      .map(({ id, installed, binary, home }) => [id, installed, binary, home]),
  );
  useEffect(() => {
    live.current = true;
    for (const [id] of JSON.parse(asked) as [string][]) void load(id);
    return () => {
      live.current = false;
    };
  }, [asked, asks]);
  return { infos, load };
}
