import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { findCli, type Launch } from "@w-code/agents";
import {
  codexRuntime,
  accountId,
  accountName,
  accountProblem,
  firstAccount,
  isAccountInput,
  refOf,
  type Account,
  type AccountEntry,
  type AccountRef,
} from "@w-code/agents/accounts";
import { withEnv, type Env } from "@w-code/agents/process";
import {
  isLimitProvider,
  readLimits,
  redeemReset,
  type LimitAccount,
  type LimitProvider,
} from "@w-code/agents/limits";
import { providerIds, providerInfo, type Found, type Provider } from "@w-code/agents/providers";
import type { McpValue } from "@w-code/mcp";
import { requireCli } from "./clis";
import type { McpSecrets } from "../mcp/mcp";
import type { InstalledAgent } from "./registry";

const fromHome = (path: string) => (/^~[\\/]/.test(path) ? join(homedir(), path.slice(2)) : path);

/**
 * The accounts of every provider and how each CLI is started. A row holds what the user typed
 * into Settings. Secret variables are in the credential store only.
 */
export function accountStore(
  db: Database,
  secrets: McpSecrets,
  /** The folder of the accounts the user adds, one inside it for each. */
  folder: string,
  busy: (account: AccountRef) => boolean,
  /** What the policy of this computer says. No CLI of a refused provider is started for a thread. */
  allows: (provider: Provider) => boolean = () => true,
  /** An agent that was installed from the ACP Registry. */
  installed: (agent: string) => InstalledAgent | undefined = () => undefined,
) {
  db.run("CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  db.run("CREATE TABLE IF NOT EXISTS provider_installs(provider TEXT PRIMARY KEY, path TEXT NOT NULL)");
  db.run("CREATE TABLE IF NOT EXISTS retired_accounts(id TEXT PRIMARY KEY)");
  const rows = db.query<{ data: string }, []>("SELECT data FROM accounts ORDER BY rowid");
  const write = db.query(
    "INSERT INTO accounts VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
  );
  const drop = db.query("DELETE FROM accounts WHERE id=?");
  function list() {
    const saved = rows.all().map((row): Account => JSON.parse(row.data));
    return providerIds.flatMap((provider) => {
      const own = saved.filter((account) => account.provider === provider);
      if (providerInfo[provider].custom) return own;
      const first = own.find((account) => account.id === provider) ?? firstAccount(provider);
      return [first, ...own.filter((account) => account.id !== provider)];
    });
  }
  const homeOf = ({ id, provider, home }: Account) =>
    home ? fromHome(home) : id === provider ? undefined : join(folder, id);
  function program({ provider, binary, registry, managedCodex }: Account, env: Env) {
    if (managedCodex) return installed(codexRuntime)?.path ?? null;
    if (registry && !binary) return installed(registry)?.path ?? null;
    const all = withEnv(env);
    const PATH = Object.entries(all).find(([name]) => name.toUpperCase() === "PATH")?.[1];
    return binary ? Bun.which(fromHome(binary), { PATH }) : findCli(provider, PATH);
  }
  const plainEnv = ({ env }: Account): Env =>
    Object.fromEntries(env.flatMap((value) => ("value" in value ? [[value.name, value.value]] : [])));
  const entries = () =>
    list().map((account): AccountEntry => ({
      ...account,
      installed: allows(account.provider) && program(account, plainEnv(account)) !== null,
    }));

  // Saving waits for the credential store. One change at a time keeps rows and secrets in step.
  let queue: Promise<unknown> = Promise.resolve();
  function change(work: () => Promise<unknown>) {
    const done = queue.then(work).then(entries);
    queue = done.catch(() => {});
    return done;
  }
  const keysOf = ({ env }: Account) => env.flatMap((value) => ("secret" in value ? [value.secret] : []));
  // A leftover entry is unreachable without its key, so a failed delete does not undo the change.
  const forget = (keys: string[]) => Promise.allSettled(keys.map((key) => secrets(key).delete()));
  /** The account a thread names. It never falls back to another one, which could bill someone else. */
  function find(ref: AccountRef, override?: boolean) {
    const account = list().find((item) => item.id === accountId(ref) && item.provider === ref.provider);
    if (!account)
      throw Error("The account of this thread was removed. Choose another one in the model picker.");
    if (!allows(account.provider))
      throw Error(`${accountName(account)} is not allowed on this computer. Choose another agent.`);
    if (!(override ?? account.enabled))
      throw Error(`${accountName(account)} is turned off. Turn it on under Settings → Providers.`);
    return account;
  }

  /** Corrects what a look on the PATH found for the first accounts that are started another way. */
  function found(onPath: Found) {
    const result = { ...onPath };
    for (const account of list())
      if (account.id === account.provider && (account.binary || account.env.length))
        result[account.provider] = program(account, plainEnv(account)) !== null;
    for (const provider of providerIds) if (!allows(provider)) result[provider] = false;
    return result;
  }

  return {
    entries,
    allowed: allows,
    recordInstall(provider: Provider, path: string) {
      db.run("INSERT OR REPLACE INTO provider_installs VALUES (?,?)", [provider, path]);
    },
    managed(account: Account) {
      if (account.binary || account.env.some((item) => item.name.toUpperCase() === "PATH")) return false;
      if (account.managedCodex) return !!installed(codexRuntime);
      if (account.registry) return !!installed(account.registry);
      const path = findCli(account.provider);
      return (
        !!path &&
        !!db
          .query("SELECT 1 FROM provider_installs WHERE provider=? AND path=?")
          .get(account.provider, path)
      );
    },
    /** The folders of the accounts that do not leave it to the CLI. */
    homes: () =>
      list().flatMap((account) => {
        const home = homeOf(account);
        return home ? [{ provider: account.provider, home }] : [];
      }),
    find,
    byId(id: string) {
      const account = list().find((item) => item.id === id);
      if (!account) throw Error("This account no longer exists.");
      return account;
    },
    found,
    /** The first accounts a thread can start on: turned on, with a CLI. */
    ready(onPath: Found) {
      const result = found(onPath);
      for (const account of list())
        if (account.id === account.provider && !account.enabled) result[account.provider] = false;
      return result;
    },
    /** `agent` is the one of the ACP Registry a new account is made from. It stays with the account. */
    save: (given: unknown, agent?: string) =>
      change(async () => {
        if (!isAccountInput(given)) throw Error("Invalid account");
        const all = list();
        const registry =
          given.id === undefined ? agent : all.find(({ id }) => id === given.id)?.registry;
        const input = { ...given, registry };
        const before = all.find(({ id, provider }) => id === input.id && provider === input.provider);
        if (input.id !== undefined && !before) throw Error("This account no longer exists.");
        const about = providerInfo[input.provider];
        if (!before && !about.homeVariable && !about.custom)
          throw Error(`${about.name} has one account.`);
        const problem = accountProblem(
          input,
          all.filter((account) => account !== before),
        );
        if (problem) throw Error(problem.message);
        const id = before?.id ?? input.requestedId ?? crypto.randomUUID().slice(0, 8);
        if (
          !before &&
          (all.some((item) => item.id === id) ||
            existsSync(join(folder, id)) ||
            db.query("SELECT 1 FROM retired_accounts WHERE id=?").get(id))
        )
          throw Error("This instance ID has already been used. Choose another one.");
        const saved = new Set(before && keysOf(before));
        const added: string[] = [];
        try {
          const env: McpValue[] = [];
          for (const value of input.env) {
            if ("set" in value) {
              const secret = crypto.randomUUID();
              added.push(secret);
              await secrets(secret)
                .set(value.set)
                .catch(() => {
                  throw Error(`The credential store of this computer did not take ${value.name}.`);
                });
              env.push({ name: value.name, secret });
            } else if ("secret" in value) {
              if (!saved.has(value.secret)) throw Error("Invalid account");
              env.push({ name: value.name, secret: value.secret });
            } else env.push({ name: value.name, value: value.value });
          }
          const { provider, name, enabled, binary, args, home, color } = input;
          const account: Account = {
            ...{ id, provider, name, enabled, binary, args, env, home },
            ...(registry && { registry }),
            ...(color && { color }),
            ...(input.managedCodex && { managedCodex: true }),
            ...(input.usageAccess === false && { usageAccess: false }),
          };
          write.run(id, JSON.stringify(account));
          const kept = keysOf(account);
          await forget([...saved].filter((key) => !kept.includes(key)));
        } catch (error) {
          await forget(added);
          throw error;
        }
      }),
    remove: (id: unknown) =>
      change(async () => {
        const account = list().find((item) => item.id === id);
        if (!account || account.id === account.provider) throw Error("This account no longer exists.");
        if (busy({ provider: account.provider, account: account.id }))
          throw Error(`Stop the running threads of ${accountName(account)} first.`);
        db.run("INSERT OR IGNORE INTO retired_accounts VALUES (?)", [account.id]);
        drop.run(account.id);
        await forget(keysOf(account));
        // The sign-in goes with it. A folder the user named is theirs to keep.
        if (!account.home)
          await rm(join(folder, account.id), { recursive: true, force: true, maxRetries: 5 }).catch(
            () => {},
          );
      }),
    async launch(ref: AccountRef, override?: boolean): Promise<Launch> {
      const account = find(ref, override);
      requireCli(account.provider);
      const { homeVariable, credentials = [] } = providerInfo[account.provider];
      const env: Env = {};
      // An added account has its own sign-in. A key in the app's environment would win over it.
      if (account.id !== account.provider) for (const name of credentials) env[name] = undefined;
      const home = homeOf(account);
      if (home && homeVariable) {
        mkdirSync(home, { recursive: true, mode: 0o700 });
        env[homeVariable] = home;
      }
      const hidden: string[] = [];
      for (const value of account.env) {
        if ("value" in value) {
          env[value.name] = value.value;
          continue;
        }
        const text = await secrets(value.secret)
          .get()
          .catch(() => null);
        if (text === null)
          throw Error(
            `The saved value of ${value.name} is gone. Enter it again under Settings → Providers → ${accountName(account)}.`,
          );
        env[value.name] = text;
        hidden.push(text);
      }
      const binary = program(account, env);
      if (!binary)
        throw Error(
          account.binary
            ? `${accountName(account)} was not found at ${account.binary}. Check Settings → Providers.`
            : `${accountName(account)} is not installed.`,
        );
      const agent = account.managedCodex
        ? installed(codexRuntime)
        : account.registry && !account.binary
          ? installed(account.registry)
          : undefined;
      if (agent)
        return {
          command: agent.command,
          args: [...agent.args, ...account.args],
          env: { ...agent.env, ...env },
          secrets: hidden,
        };
      return { command: [binary], args: account.args, env, secrets: hidden };
    },
  };
}
type Accounts = ReturnType<typeof accountStore>;

/** The allowance of every account that is on and whose CLI reports one. */
export async function accountLimits(accounts: Accounts, signal: AbortSignal) {
  const asked = accounts.entries().map(async (entry): Promise<LimitAccount[]> => {
    const { provider } = entry;
    if (entry.usageAccess === false || !entry.enabled || !entry.installed || !isLimitProvider(provider))
      return [];
    const { account } = refOf(entry);
    // An account that cannot start says so in its threads and in Settings.
    const launch = await accounts.launch({ provider, account }).catch(() => undefined);
    return launch ? [{ provider, account, launch }] : [];
  });
  return readLimits((await Promise.all(asked)).flat(), signal);
}
export const accountReset =
  (accounts: Accounts) =>
  async (provider: LimitProvider, option?: string, signal?: AbortSignal, account?: string) =>
    redeemReset(
      { provider, account, launch: await accounts.launch({ provider, account }) },
      option,
      signal,
    );
