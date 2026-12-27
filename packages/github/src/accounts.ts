import { createApi, type Fetch } from "@w-code/forges/http";
import type { ForgeOptions } from "@w-code/forges";
import type { Database } from "bun:sqlite";
import { execute } from ".";
import { appId, appSignIn, accessToken, type Session } from "./appSignIn";

export const dotCom = "github.com";
/** A GitHub that gh is signed in to. gh keeps the tokens. */
export type GitHubHost = {
  host: string;
  accounts: string[];
  /** The one gh itself uses. */
  active?: string;
  /** The one picked in Settings instead. */
  chosen?: string;
  saved?: string;
  app?: boolean;
  disabled?: boolean;
  overrides?: Record<string, string>;
};

type Token = { token: string | null; until: number };
type Saved = { host: string; login: string; secret: string };
let saved = new Map<string, Saved>();
let disabled = new Set<string>();
let rules = new Map<string, Record<string, string>>();
let store: ForgeOptions["secrets"] | undefined;
let request: Fetch | undefined;
const base = (host: string) =>
  host === dotCom ? "https://api.github.com" : "https://" + host + "/api/v3";
export function environmentToken(host: string) {
  if (host !== dotCom || Bun.which("gh", { PATH: process.env.PATH })) return;
  return process.env.GH_TOKEN?.trim() || process.env.GITHUB_TOKEN?.trim();
}
// An Actions log may redirect to a signed download. Never forward the API credential there.
function logRequest(send: Fetch = fetch): Fetch {
  return async (url, init) => {
    const response = await send(url, init);
    const target = response.headers.get("location");
    if (
      response.status !== 302 ||
      !target ||
      !/^https:\/\/[a-z0-9-]+\.blob\.core\.windows\.net\//i.test(target)
    )
      return response;
    await response.body?.cancel();
    return send(target, { method: "GET", signal: init.signal, redirect: "error" });
  };
}
export const tokenApi = async (host: string, graph = false, log = false) => {
  if (disabled.has(host)) throw Error("GitHub is turned off for " + host + " in Settings.");
  const item = saved.get(host);
  if (!item && !environmentToken(host)) return;
  const token = !item
    ? environmentToken(host)
    : item.secret.startsWith("app-") && store
      ? await accessToken(item.secret, store(item.secret), request)
      : await store?.(item.secret).get();
  if (!token) throw Error("The saved GitHub token is unavailable. Save it again in Settings.");
  return createApi(
    "GitHub",
    graph && host !== dotCom ? "https://" + host + "/api" : base(host),
    { authorization: "Bearer " + token },
    log ? logRequest(request) : request,
  );
};
export const savedLogin = (host: string) => (disabled.has(host) ? undefined : saved.get(host)?.login);
export const githubEnabled = (host: string) => !disabled.has(host);
let chosen = new Map<string, string>();
const tokens = new Map<string, Promise<Token>>();

/** gh would send these to every server it is asked to call, and a Git remote names the server. */
const loose = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];
export const withheld = (host: string): Record<string, string | undefined> =>
  host === dotCom || process.env.GH_HOST?.trim().toLowerCase() === host
    ? {}
    : Object.fromEntries(loose.map((name) => [name, undefined]));

async function tokenOf(host: string, login?: string) {
  const key = [host, login].join(" ");
  const kept = await tokens.get(key);
  if (kept && kept.until > Date.now()) return kept.token;
  const read = execute("gh", [
    "auth",
    "token",
    "--hostname",
    host,
    ...(login ? ["--user", login] : []),
  ]).then(
    (out) => ({ token: out.trim() || null, until: Date.now() + 300_000 }),
    // Someone may be signing in right now.
    () => ({ token: null, until: Date.now() + 10_000 }),
  );
  tokens.set(key, read);
  return (await read).token;
}

/** Whether gh has a sign-in for this server, which makes it a GitHub. Asks no server. */
export const onGitHub = async (host: string) =>
  /^[a-z0-9][a-z0-9.-]*(:\d+)?$/.test(host) && (saved.has(host) || !!(await tokenOf(host)));

/** The variables with which gh acts as the picked account. The token goes to that process only. */
export async function accountEnv(
  host: string,
  repository?: string,
): Promise<Record<string, string | undefined>> {
  if (disabled.has(host)) throw Error("GitHub is turned off for " + host + " in Settings.");
  const repo = repository?.toLowerCase();
  const overrides = rules.get(host);
  const override = repo && (overrides?.[repo] ?? overrides?.[repo.split("/")[0]]);
  const login = override || chosen.get(host);
  if (!login) return withheld(host);
  const token = await tokenOf(host, login);
  if (!token && override) return accountEnv(host);
  if (!token)
    throw Error(
      `gh is no longer signed in to ${host} as ${login}. Sign in again with gh auth login, or pick another account in Settings, Source control & issues.`,
    );
  const cloud = host === dotCom || host.endsWith(".ghe.com");
  return { ...withheld(host), [cloud ? "GH_TOKEN" : "GH_ENTERPRISE_TOKEN"]: token };
}
export const chosenAccount = (host: string) => chosen.get(host);

/** Only names leave this function. The rest of the answer describes the tokens. */
export async function githubHosts(): Promise<GitHubHost[]> {
  type Found = { login?: string; active?: boolean; state?: string };
  // Older versions of gh do not know --json, and then keep to the account they use themselves.
  const answer = await execute("gh", ["auth", "status", "--json", "hosts"])
    .then((out): { hosts?: Record<string, Found[]> } => JSON.parse(out))
    .catch(() => null);
  const hosts = answer?.hosts ?? {};
  for (const host of [...saved.keys(), ...disabled]) hosts[host] ??= [];
  return Object.entries(hosts).flatMap(([host, found]) => {
    const login = chosen.get(host);
    const usable = found.filter(({ state, login }) => state !== "error" && login);
    if (!usable.length && !saved.has(host) && !disabled.has(host)) return [];
    return {
      host,
      accounts: usable.map(({ login }) => login!),
      active: usable.find(({ active }) => active)?.login,
      ...(login && { chosen: login }),
      ...(saved.has(host) && { saved: saved.get(host)!.login }),
      ...(saved.get(host)?.secret.startsWith("app-") && { app: true }),
      ...(disabled.has(host) && { disabled: true }),
      ...(rules.has(host) && { overrides: rules.get(host) }),
    };
  });
}

/** Which account is used on which host. The choice is saved with the profile, by name only. */
export function githubChoices(db: Database, options?: Pick<ForgeOptions, "secrets" | "request">) {
  store = options?.secrets;
  request = options?.request;
  db.run(
    "CREATE TABLE IF NOT EXISTS githubTokens(host TEXT PRIMARY KEY, login TEXT NOT NULL, secret TEXT NOT NULL)",
  );
  db.run("CREATE TABLE IF NOT EXISTS githubDisabled(host TEXT PRIMARY KEY)");
  db.run(
    "CREATE TABLE IF NOT EXISTS githubRules(host TEXT, repository TEXT, login TEXT, PRIMARY KEY(host,repository))",
  );
  db.run("CREATE TABLE IF NOT EXISTS githubAccounts(host TEXT PRIMARY KEY, login TEXT NOT NULL)");
  const read = () => {
    const rows = db.query<{ host: string; login: string }, []>("SELECT * FROM githubAccounts").all();
    saved = new Map(
      db
        .query<Saved, []>("SELECT * FROM githubTokens")
        .all()
        .map((row) => [row.host, row]),
    );
    disabled = new Set(
      db
        .query<{ host: string }, []>("SELECT host FROM githubDisabled")
        .all()
        .map((row) => row.host),
    );
    rules = new Map();
    for (const row of db
      .query<{ host: string; repository: string; login: string }, []>("SELECT * FROM githubRules")
      .all()) {
      const map = rules.get(row.host) ?? Object.create(null);
      map[row.repository] = row.login;
      rules.set(row.host, map);
    }
    chosen = new Map(rows.map(({ host, login }) => [host, login]));
  };
  read();
  const device = appSignIn(request);
  async function saveToken(host: string, value: string | null, session?: Session) {
    if (
      !store ||
      typeof host !== "string" ||
      !/^[a-z0-9][a-z0-9.-]*(?::[0-9]{1,5})?$/.test(host) ||
      host.length > 253
    )
      throw Error("Enter a GitHub host name.");
    if (value !== null) {
      if (typeof value !== "string" || !/^[!-~]{1,2500}$/.test(value))
        throw Error("Enter a GitHub token.");
      const { login } = await createApi(
        "GitHub",
        base(host),
        { authorization: "Bearer " + value },
        request,
      ).get<{ login: string }>("/user");
      if (typeof login !== "string" || !login) throw Error("Could not verify this GitHub token.");
      const secret = (session ? "app-" : "") + crypto.randomUUID();
      await store(secret).set(session ? JSON.stringify(session) : value);
      db.query("INSERT OR REPLACE INTO githubTokens VALUES (?,?,?)").run(host, login, secret);
    } else db.query("DELETE FROM githubTokens WHERE host=?").run(host);
    const old = saved.get(host);
    read();
    if (old)
      await store(old.secret)
        .delete()
        .catch(() => {});
    return githubHosts();
  }
  return {
    token: (host: string, value: string | null) => saveToken(host, value),
    appEnabled: () => !!store && !!appId(),
    start: device.start,
    cancel: device.cancel,
    async poll(id: string) {
      const result = await device.poll(id);
      if (!result.session) return result.interval;
      await saveToken(dotCom, result.session.access, result.session);
      return 0;
    },
    async configure(host: string, enabled: boolean, repository?: string, login?: string) {
      const known = (await githubHosts()).find((item) => item.host === host);
      if (!known || typeof enabled !== "boolean") throw Error("Unknown GitHub host.");
      if (repository !== undefined) {
        if (
          typeof repository !== "string" ||
          !/^[a-z0-9-]+(?:\/[a-z0-9_.-]+)?$/i.test(repository) ||
          repository.length > 256
        )
          throw Error("Enter an owner or owner/repository.");
        if (login && !known.accounts.includes(login)) throw Error("Unknown GitHub login.");
        if (login)
          db.query("INSERT OR REPLACE INTO githubRules VALUES (?,?,?)").run(
            host,
            repository.toLowerCase(),
            login,
          );
        else
          db.query("DELETE FROM githubRules WHERE host=? AND repository=?").run(
            host,
            repository.toLowerCase(),
          );
      } else if (enabled) db.query("DELETE FROM githubDisabled WHERE host=?").run(host);
      else db.query("INSERT OR IGNORE INTO githubDisabled VALUES (?)").run(host);
      read();
      tokens.clear();
      return githubHosts();
    },
    /** Null goes back to the account gh uses. */
    async choose(host: string, login: string | null) {
      const known = (await githubHosts()).find((item) => item.host === host);
      if (!known || (login !== null && !known.accounts.includes(login)))
        throw Error("gh is not signed in with this account. Rescan and pick again.");
      if (login === null) db.query("DELETE FROM githubAccounts WHERE host=?").run(host);
      else db.query("INSERT OR REPLACE INTO githubAccounts VALUES (?,?)").run(host, login);
      read();
      tokens.clear();
      return githubHosts();
    },
  };
}
