import type { Database } from "bun:sqlite";
import { execute } from ".";

export const dotCom = "github.com";
/** A GitHub that gh is signed in to. gh keeps the tokens. */
export type GitHubHost = {
  host: string;
  accounts: string[];
  /** The one gh itself uses. */
  active?: string;
  /** The one picked in Settings instead. */
  chosen?: string;
};

type Token = { token: string | null; until: number };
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
  /^[a-z0-9][a-z0-9.-]*(:\d+)?$/.test(host) && !!(await tokenOf(host));

/** The variables with which gh acts as the picked account. The token goes to that process only. */
export async function accountEnv(host: string): Promise<Record<string, string | undefined>> {
  const login = chosen.get(host);
  if (!login) return withheld(host);
  const token = await tokenOf(host, login);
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
  return Object.entries(answer?.hosts ?? {}).flatMap(([host, found]) => {
    const login = chosen.get(host);
    const usable = found.filter(({ state, login }) => state !== "error" && login);
    if (!usable.length) return [];
    return {
      host,
      accounts: usable.map(({ login }) => login!),
      active: usable.find(({ active }) => active)?.login,
      ...(login && { chosen: login }),
    };
  });
}

/** Which account is used on which host. The choice is saved with the profile, by name only. */
export function githubChoices(db: Database) {
  db.run("CREATE TABLE IF NOT EXISTS githubAccounts(host TEXT PRIMARY KEY, login TEXT NOT NULL)");
  const read = () => {
    const rows = db.query<{ host: string; login: string }, []>("SELECT * FROM githubAccounts").all();
    chosen = new Map(rows.map(({ host, login }) => [host, login]));
  };
  read();
  return {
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
