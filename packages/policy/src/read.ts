import { readFileSync } from "node:fs";
import { isAccess } from "@w-code/agents/access";
import { isProvider, providerIds } from "@w-code/agents/providers";
import { validPreference } from "@w-code/host/system/preferences";
import { defaults, type Preferences } from "@w-code/preferences";
import { builtIns } from "@w-code/themes/builtin";
import { allowsAccess, allowsProvider, type ManagedKey, type Policy } from ".";
import { readMachineString } from "./registry";

/** The policy cannot be used as it is. The app does not start, so it never only looks managed. */
export class PolicyError extends Error {
  constructor(
    readonly source: string,
    reason: string,
  ) {
    super(
      `W Code cannot use the policy at ${source}: ${reason}. It does not start until an administrator fixes this.`,
    );
  }
}

const registryKey = "SOFTWARE\\Policies\\WCodeBun";
const files: Partial<Record<NodeJS.Platform, string>> = {
  // Users can create a missing folder in ProgramData, and point %ProgramFiles% somewhere else.
  win32: "C:\\Program Files\\WCodeBun\\policy.json",
  darwin: "/Library/Application Support/WCodeBun/policy.json",
};

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields =>
  !!value && typeof value === "object" && !Array.isArray(value);
/** An unknown name can be a restriction of a newer version, which this one would not enforce. */
function onlyKnown(value: Fields, names: string[], where: string) {
  const unknown = Object.keys(value).find((name) => !names.includes(name));
  if (unknown !== undefined) throw Error(`this version does not know "${unknown}" in ${where}`);
}

function parseSettings(value: unknown): Policy["settings"] {
  if (!isObject(value)) throw Error('"settings" is not an object');
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(defaults, key) || key === "customThemes" || key === "bindings")
      throw Error(`"${key}" is not a setting a policy can manage`);
    if (!isObject(item) || typeof item.locked !== "boolean" || !Object.hasOwn(item, "value"))
      throw Error(`"${key}" needs a "value" and a "locked" of true or false`);
    onlyKnown(item, ["value", "locked"], `"${key}"`);
    const theme = { lightTheme: "light", darkTheme: "dark" }[key] as "light" | "dark" | undefined;
    if (
      item.value === null ||
      !validPreference(key as ManagedKey, item.value) ||
      (theme && !builtIns.some(({ id, [theme]: palette }) => id === item.value && palette))
    )
      throw Error(`"${key}" cannot have the value ${JSON.stringify(item.value)}`);
  }
  return value as Policy["settings"];
}

function parseLimits(value: unknown): Policy["limits"] {
  if (!isObject(value)) throw Error('"limits" is not an object');
  onlyKnown(value, ["maxAccess", "providers", "connect", "updates"], '"limits"');
  const { maxAccess, providers } = value;
  if (maxAccess !== undefined && !isAccess(maxAccess))
    throw Error(`"maxAccess" cannot be ${JSON.stringify(maxAccess)}`);
  if (
    providers !== undefined &&
    !(Array.isArray(providers) && providers.length > 0 && providers.every(isProvider))
  )
    throw Error(`"providers" must list one or more of ${providerIds.join(", ")}`);
  for (const name of ["connect", "updates"])
    if (value[name] !== undefined && typeof value[name] !== "boolean")
      throw Error(`"${name}" must be true or false`);
  return value as Policy["limits"];
}

/** Checks a whole policy. Throws the reason in words an administrator can act on. */
export function parsePolicy(text: string): Policy {
  let value: unknown;
  try {
    // Windows editors can put a byte order mark first.
    value = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw Error("it is not valid JSON");
  }
  if (!isObject(value)) throw Error("it is not a JSON object");
  onlyKnown(value, ["schemaVersion", "organization", "supportUrl", "settings", "limits"], "the policy");
  const { schemaVersion, organization, supportUrl } = value;
  if (schemaVersion !== 1) throw Error('"schemaVersion" must be 1');
  if (typeof organization !== "string" || !organization.trim() || organization.length > 100)
    throw Error('"organization" needs a name of up to 100 characters');
  if (
    supportUrl !== undefined &&
    !(typeof supportUrl === "string" && /^https:\/\/\S+$/.test(supportUrl))
  )
    throw Error('"supportUrl" must start with https://');
  const policy: Policy = {
    organization: organization.trim(),
    ...(supportUrl !== undefined && { supportUrl }),
    settings: parseSettings(value.settings ?? {}),
    limits: parseLimits(value.limits ?? {}),
  };
  const setting = <K extends ManagedKey>(key: K): Preferences[K] | undefined =>
    policy.settings[key]?.value;
  const access = setting("defaultAccess");
  if (access && !allowsAccess(policy, access)) throw Error('"defaultAccess" is above "maxAccess"');
  for (const key of ["defaultProvider", "textProvider", "guideProvider"] as const) {
    const provider = setting(key);
    if (isProvider(provider) && !allowsProvider(policy, provider))
      throw Error(`"${key}" is not in "providers"`);
  }
  return policy;
}

export type PolicySources = {
  file: string;
  /** Reads the Group Policy value. Undefined when there is none. */
  registry?: () => string | undefined;
};
const systemSources = (): PolicySources => ({
  file: files[process.platform] ?? "/etc/w-code-bun/policy.json",
  registry: process.platform === "win32" ? () => readMachineString(registryKey, "Policy") : undefined,
});

function readFile(path: string) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
    throw new PolicyError(path, "the file cannot be read");
  }
}

/** The policy of this computer, read once at the start. Two places are refused, not merged. */
export function readPolicy({ file, registry }: PolicySources = systemSources()): Policy | undefined {
  const key = "HKLM\\" + registryKey;
  let value: string | undefined;
  try {
    value = registry?.();
  } catch (error) {
    throw new PolicyError(key, error instanceof Error ? error.message : String(error));
  }
  const text = readFile(file);
  if (value !== undefined && text !== undefined)
    throw new PolicyError(key, `there is another one at ${file}, and only one can apply`);
  const found = value ?? text;
  if (found === undefined) return;
  try {
    return parsePolicy(found);
  } catch (error) {
    throw new PolicyError(value === undefined ? file : key, (error as Error).message);
  }
}
