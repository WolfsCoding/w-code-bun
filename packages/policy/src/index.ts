// Browser-safe: the workbench imports this file directly. The behavior follows T3 Code's managed policy.
import { accessModes, type Access } from "@w-code/agents/access";
import type { Preferences } from "@w-code/preferences";
import type { Provider } from "@w-code/contracts";

/** Saved themes and shortcuts are the user's own work, merged from several places. */
export type ManagedKey = Exclude<keyof Preferences, "customThemes" | "bindings">;
/** What an administrator decided for every user of this computer. */
export type Policy = {
  organization: string;
  supportUrl?: string;
  /** Not locked, a value only replaces the built-in default. */
  settings: { [K in ManagedKey]?: { value: Preferences[K]; locked: boolean } };
  limits: {
    /** The broadest permission mode a turn can run with. */
    maxAccess?: Access;
    /** The only agents that run. */
    providers?: Provider[];
    connect?: boolean;
    updates?: boolean;
    allowNightly?: boolean;
  };
};

export const isLocked = (policy: Policy | undefined, key: keyof Preferences) =>
  !!policy?.settings[key as ManagedKey]?.locked;

const onlyProvider = (policy: Policy | undefined) => {
  const { providers } = policy?.limits ?? {};
  return providers?.length === 1 ? providers[0] : undefined;
};
/** The other agents write no titles or commit messages. */
const writesTexts = (provider?: Provider) => provider === "codex" || provider === "claude";

/** Whether the user has no say in a setting: it is locked, or a limit leaves one choice. */
export const isDecided = (policy: Policy | undefined, key: keyof Preferences) =>
  isLocked(policy, key) ||
  (key === "defaultProvider" && !!onlyProvider(policy)) ||
  (key === "textProvider" && writesTexts(onlyProvider(policy))) ||
  (key === "defaultAccess" && policy?.limits.maxAccess === accessModes[0]);

/** The values of a policy that are locked, or the ones that are not. */
export function managedValues(policy: Policy | undefined, locked: boolean): Partial<Preferences> {
  return Object.fromEntries(
    Object.entries(policy?.settings ?? {}).flatMap(([key, item]) =>
      item.locked === locked ? [[key, item.value]] : [],
    ),
  );
}

export function allowsAccess(policy: Policy | undefined, access: Access | "read-only") {
  const max = policy?.limits.maxAccess;
  return !max || access === "read-only" || accessModes.indexOf(access) <= accessModes.indexOf(max);
}
export const allowsProvider = (policy: Policy | undefined, provider: Provider) =>
  policy?.limits.providers?.includes(provider) ?? true;

/** Why a turn cannot run, or undefined when it can. */
export function refusal(
  policy: Policy | undefined,
  { provider, access }: { provider: Provider; access: Access | "read-only" },
) {
  if (!policy) return;
  if (!allowsProvider(policy, provider))
    return `${policy.organization} does not allow this agent. Choose another one.`;
  if (!allowsAccess(policy, access))
    return `${policy.organization} does not allow this permission mode. Choose a lower one.`;
}

/** Preferences within the limits, so a new thread never starts with something that cannot run. */
export function withinLimits(prefs: Preferences, policy: Policy | undefined): Preferences {
  const { maxAccess } = policy?.limits ?? {};
  const only = onlyProvider(policy);
  const refused = (provider: string) => !allowsProvider(policy, provider as Provider);
  const { defaultProvider, textProvider, guideProvider } = prefs;
  return {
    ...prefs,
    ...(maxAccess && !allowsAccess(policy, prefs.defaultAccess) && { defaultAccess: maxAccess }),
    ...(defaultProvider !== "last" && refused(defaultProvider) && { defaultProvider: "last", defaultAccount: "" }),
    ...(textProvider !== "thread" && refused(textProvider) && { textProvider: "thread", textAccount: "" }),
    ...(prefs.sourceControlModel && refused(typeof prefs.sourceControlModel === "string" ? prefs.sourceControlModel : prefs.sourceControlModel.provider) && { sourceControlModel: null }),
    ...(prefs.fallbackModel && refused(prefs.fallbackModel.provider) && { fallbackModel: null }),
    ...(guideProvider !== "text" && refused(guideProvider) && { guideProvider: "text", guideModel: "" }),
    ...(only && defaultProvider !== only && { defaultProvider: only, defaultAccount: "" }),
    ...((only === "codex" || only === "claude") &&
      textProvider !== only && { textProvider: only, textAccount: "" }),
  };
}
