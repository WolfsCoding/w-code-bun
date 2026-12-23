import type { Database } from "bun:sqlite";
import type { SecretStore } from "../connect/secrets";
import { git } from "../workspace/git";
import { forgeAccounts, type SavedAccount } from "./accounts";
import type { Fetch } from "./http";
import { accountFor, parseRemote, serviceAt } from "./remote";
import { services } from "./services";

export type ForgeOptions = {
  /** One entry of the credential store. Without it no token can be saved. */
  secrets: (key: string) => SecretStore;
  /** Sends the requests. A test answers them itself. */
  request?: Fetch;
};

/** The account a checkout's origin belongs to. Nothing is sent to find out. */
export async function originOf(root: string, accounts: SavedAccount[]) {
  const url = await git(root, ["remote", "get-url", "origin"]).catch(() => {
    throw Error("No Git origin found. Open a repository that has one.");
  });
  const remote = parseRemote(url);
  if (!remote) throw Error("The origin of this repository is not an address of a hosting service.");
  const found = accountFor(remote, accounts);
  if (found) return found;
  const service = serviceAt(remote.host);
  throw Error(
    service
      ? `Sign in to ${services[service].name} for ${remote.host} in Settings, Source control & issues.`
      : `${remote.host} is not a service W Code Bun knows. If it runs GitLab, Forgejo or Gitea, sign in to it in Settings, Source control & issues.`,
  );
}

export function forges(db: Database, { secrets, request }: ForgeOptions) {
  const accounts = forgeAccounts(db, secrets, request);
  return { accounts };
}
