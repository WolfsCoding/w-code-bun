// Browser-safe: the workbench imports this file directly. The behavior follows T3 Code's managed policy.
import { accessModes, type Access } from "../agents/access";
import type { Preferences } from "../preferences";
import type { Provider } from "../protocol";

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
  };
};

export const isLocked = (policy: Policy | undefined, key: keyof Preferences) =>
  !!policy?.settings[key as ManagedKey]?.locked;

/** Whether the user has no say in a setting: it is locked, or a limit leaves one choice. */
export const isDecided = (policy: Policy | undefined, key: keyof Preferences) =>
  isLocked(policy, key) ||
  (["defaultProvider", "textProvider"].includes(key) && policy?.limits.providers?.length === 1) ||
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

/** What was found about each agent, with `none` for the ones the policy leaves out. */
export const onlyAllowed = <T>(
  policy: Policy | undefined,
  found: Record<Provider, T>,
  none: T,
): Record<Provider, T> => ({
  codex: allowsProvider(policy, "codex") ? found.codex : none,
  claude: allowsProvider(policy, "claude") ? found.claude : none,
});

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
  const { maxAccess, providers } = policy?.limits ?? {};
  const only = providers?.length === 1 ? providers[0] : undefined;
  return {
    ...prefs,
    ...(maxAccess && !allowsAccess(policy, prefs.defaultAccess) && { defaultAccess: maxAccess }),
    ...(only && { defaultProvider: only, textProvider: only }),
  };
}
