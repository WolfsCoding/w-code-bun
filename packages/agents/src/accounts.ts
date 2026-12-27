// Browser-safe: Settings, the host and the agents share these types and checks.
import { isValue, valuesProblem, type McpInputValue, type McpValue } from "@w-code/mcp";
import { isProvider, providerInfo, type Provider } from "./providers";

type Shape<Value> = {
  provider: Provider;
  /** Empty shows the provider's own name. */
  name: string;
  enabled: boolean;
  /** Existing accounts keep their prior Usage behavior until explicitly opted out. */
  usageAccess?: boolean;
  /** A private Codex installation, independent of the command on PATH. */
  managedCodex?: boolean;
  /** The program to start. Empty finds the provider's CLI by its name. */
  binary: string;
  args: string[];
  /** Variables for the CLI. The host keeps a secret one in the credential store. */
  env: Value[];
  /** The folder of the CLI's sign-in and settings. Empty leaves it to the CLI. */
  home: string;
  /** The agent of the ACP Registry it was made from, which has its program and arguments. */
  registry?: string;
  /** Six-digit hex. Tells the account from others of its provider. */
  color?: string;
};
/**
 * One sign-in of a provider, with its own way to start the CLI. The first account of a provider
 * has the provider's ID and cannot be removed.
 */
export type Account = Shape<McpValue> & { id: string };
export type AccountInput = Shape<McpInputValue> & { id?: string; requestedId?: string };
/** `installed` is whether the program was found. */
export type AccountEntry = Account & { installed: boolean };
/** What a thread runs on. Without `account` it is the provider's first one. */
export type AccountRef = { provider: Provider; account?: string };

/** The ID of the account. It also names the account in lists, model keys and caches. */
export const accountId = ({ provider, account }: AccountRef) => account ?? provider;
export const refOf = ({ id, provider }: Pick<Account, "id" | "provider">): AccountRef =>
  id === provider ? { provider } : { provider, account: id };
export const firstAccount = (provider: Provider): Account => ({
  id: provider,
  provider,
  name: "",
  enabled: !providerInfo[provider].optional,
  binary: "",
  args: [],
  env: [],
  home: "",
});
/** Whether a first account is as W Code Bun made it, apart from being on or off. */
export const isUntouched = ({
  id,
  provider,
  name,
  binary,
  args,
  env,
  home,
  color,
  usageAccess,
  managedCodex,
}: Account) =>
  id === provider &&
  !name &&
  !binary &&
  !args.length &&
  !env.length &&
  !home &&
  !color &&
  usageAccess !== false &&
  !managedCodex;
export const accountName = ({ provider, name }: Pick<Account, "provider" | "name">) =>
  name || providerInfo[provider].name;

// The options a Claude Code thread can take. Every other one is set by W Code Bun, starts
// something else, or could loosen the thread's permission mode.
const claudeOptions = new Set([
  "--add-dir",
  "--append-system-prompt",
  "--autocompact",
  "--betas",
  "--debug",
  "--debug-file",
  "--disable-slash-commands",
  "--disallowedTools",
  "--disallowed-tools",
  "--exclude-dynamic-system-prompt-sections",
  "--fallback-model",
  "--max-budget-usd",
  "--no-chrome",
  "--plugin-dir",
  "--safe-mode",
  "--strict-mcp-config",
  "--system-prompt",
]);
function claudeArgs(args: string[]) {
  if (args.length && !args[0].startsWith("-")) return "Start with an option, such as --add-dir.";
  for (const arg of args) {
    const [option] = arg.split("=", 1);
    if (arg.startsWith("-") && !claudeOptions.has(option))
      return `W Code Bun can't pass on ${option}. It sets it itself, or it could loosen the permission mode.`;
  }
}
// `--enable` would win over the settings that keep hooks and plugins off below Full access.
function codexArgs(args: string[]) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--strict-config") continue;
    const [option, inline] = args[i].split(/=(.*)/s);
    if (option !== "-c" && option !== "--config")
      return `W Code Bun can't pass on ${option}. Codex threads take -c key=value and --strict-config.`;
    const setting = inline ?? args[++i];
    const key = /^\s*([\w."'-]+)\s*=/.exec(setting ?? "")?.[1].replace(/["']/g, "");
    if (!key) return "Write each setting as -c key=value.";
    if (key === "features" || /^features\..*(hook|plugin|app|connector)/.test(key))
      return `Codex can't get ${key} here, because permission modes depend on it. Set it in Codex's own config.toml.`;
  }
}
const argsProblem: Partial<Record<Provider, (args: string[]) => string | undefined>> = {
  claude: claudeArgs,
  codex: codexArgs,
};
/** Whether threads can pass arguments on. Which ones are safe for the others is not known. */
export const takesArgs = (provider: Provider) =>
  provider in argsProblem || !!providerInfo[provider].custom;
// These switch off or replace what holds an agent to the thread's mode.
const lockedVariables: Partial<Record<Provider, RegExp>> = {
  claude:
    /^CLAUDE_CODE_\w*(PERMISSION|MANAGED|POLICY|REMOTE_SETTINGS|ARGS_FROM_ENV|TRUST|HOOK|SANDBOX|ENTRYPOINT)/i,
  codex: /^CODEX_(INTERNAL|SANDBOX|PERMISSION|EXEC_SERVER|NETWORK)/i,
};

export type AccountProblem = {
  field: "requestedId" | "name" | "binary" | "args" | "home" | "value";
  /** The position of the variable the problem is in. */
  index?: number;
  message: string;
};
export function validInstanceId(id: string) {
  return (
    /^[a-z0-9][a-z0-9_-]{0,39}$/.test(id) &&
    !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|constructor|prototype)$/i.test(id) &&
    !isProvider(id)
  );
}
export const codexRuntime = "_codex";

const control = /[\0-\x1f\x7f]/;
const fullPath = /^([a-z]:)?[\\/]|^~[\\/]/i;
/** The first thing that stops a save. `others` are the other accounts. */
export function accountProblem(
  input: AccountInput,
  others: readonly Account[],
): AccountProblem | undefined {
  const { provider, id, name, binary, args, env, home, registry } = input;
  const { homeVariable, custom } = providerInfo[provider];
  if (input.requestedId !== undefined) {
    if (id || !validInstanceId(input.requestedId))
      return {
        field: "requestedId",
        message:
          "Use up to 40 lowercase letters, digits, hyphens or underscores. Start with a letter or digit and avoid reserved names.",
      };
    if (others.some((other) => other.id === input.requestedId))
      return { field: "requestedId", message: "Another provider already uses this ID." };
  }
  if (input.managedCodex && (provider !== "codex" || binary || id === provider || home))
    return { field: "binary", message: "A managed Codex account uses its own program and folder." };
  if (id !== provider && !name)
    return { field: "name", message: `Enter a name for this ${custom ? "agent" : "account"}.` };
  if (name.length > 60 || control.test(name))
    return { field: "name", message: "Use a shorter name on one line." };
  const shown = accountName(input).toLowerCase();
  // An agent the user added keeps its name when W Code learns to run that agent itself.
  const named = others.filter((other) => other.enabled || !providerInfo[other.provider].optional);
  if (named.some((other) => accountName(other).toLowerCase() === shown))
    return { field: "name", message: "Another account already has this name." };
  if (custom && !binary && !registry)
    return { field: "binary", message: "Enter the command that starts the agent, such as opencode." };
  if (binary.length > 1000 || control.test(binary))
    return { field: "binary", message: "Use a shorter path on one line." };
  if (/[\\/]/.test(binary) && !fullPath.test(binary))
    return { field: "binary", message: "Enter the full path, or only the name of the command." };
  if (args.some((arg) => control.test(arg)) || args.join("").length > 8000)
    return { field: "args", message: "Use shorter arguments on one line." };
  if (args.length && !takesArgs(provider))
    return { field: "args", message: `${providerInfo[provider].name} takes no arguments here.` };
  const refused = argsProblem[provider]?.(args);
  if (refused) return { field: "args", message: refused };
  if (home && (!homeVariable || home.length > 1000 || control.test(home) || !fullPath.test(home)))
    return { field: "home", message: "Enter the full path of a folder." };
  const problem = valuesProblem(env, true);
  if (problem) return problem;
  for (const [index, value] of env.entries()) {
    // A shorter one would match ordinary words, so it could not be kept out of threads.
    if ("set" in value && value.set.length < 8)
      return {
        field: "value",
        index,
        message: "A secret needs at least 8 characters. Make a shorter value plain text.",
      };
    if (homeVariable && value.name.toUpperCase() === homeVariable)
      return { field: "value", index, message: "Use the field for the folder above instead." };
    if (lockedVariables[provider]?.test(value.name))
      return {
        field: "value",
        index,
        message: "This variable could loosen the permission mode, so W Code Bun doesn't pass it on.",
      };
  }
}

const isText = (value: unknown) => typeof value === "string";
/** Whether a request has the shape of an account. `accountProblem` checks what it says. */
export function isAccountInput(input: unknown): input is AccountInput {
  if (!input || typeof input !== "object") return false;
  const {
    id,
    provider,
    name,
    enabled,
    binary,
    args,
    env,
    home,
    color,
    usageAccess,
    requestedId,
    managedCodex,
  } = input as Record<string, unknown>;
  return (
    (id === undefined || isText(id)) &&
    (color === undefined || (typeof color === "string" && /^#[\da-f]{6}$/i.test(color))) &&
    isProvider(provider) &&
    [name, binary, home].every(isText) &&
    typeof enabled === "boolean" &&
    (requestedId === undefined || isText(requestedId)) &&
    (managedCodex === undefined || typeof managedCodex === "boolean") &&
    (usageAccess === undefined || typeof usageAccess === "boolean") &&
    Array.isArray(args) &&
    args.length <= 100 &&
    args.every(isText) &&
    Array.isArray(env) &&
    env.length <= 50 &&
    env.every(isValue)
  );
}
