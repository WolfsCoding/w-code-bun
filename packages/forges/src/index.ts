import type { Database } from "bun:sqlite";
import type { SecretStore } from "@w-code/connect/secrets";
import { githubRepository } from "@w-code/github";
import { onGitHub } from "@w-code/github/accounts";
import type { PullProvider } from "@w-code/pulls/provider";
import { git } from "@w-code/workspace/git";
import { forgeAccounts, type SavedAccount } from "./accounts";
import type { IssueProvider } from "@w-code/issues/provider";
import type { IssueScope, IssueSource } from "@w-code/issues/types";
import { azurePulls } from "./azure";
import { azureIssues } from "./azureIssues";
import { dataCenterPulls } from "./bitbucketDataCenter";
import { bitbucketPulls } from "./bitbucket";
import { forgejoIssues, forgejoPulls } from "./forgejo";
import { gitcafeIssues, gitcafePulls } from "./gitcafe";
import { gitlabPulls } from "./gitlab";
import { gitlabIssues } from "./gitlabIssues";
import type { Api, Fetch } from "./http";
import { issuesOf, type IssueService } from "./issues";
import { jiraIssues } from "./jira";
import { linearIssues } from "./linear";
import { openOrigin, originStatus, type OriginCli } from "./origin";
import { pullsOf, type PullService } from "./pulls";
import { accountFor, parseRemote, serviceAt } from "./remote";
import { hostOf, originHost, services, trackers, type ServiceId } from "./services";
import { sourcesOf } from "./sources";
import { tanstackIssues, tanstackPulls } from "./tanstack";

export type ForgeOptions = {
  /** One entry of the credential store. Without it no token can be saved. */
  secrets: (key: string) => SecretStore;
  /** Sends the requests. A test answers them itself. */
  request?: Fetch;
  /** Runs the CLI of Cursor Origin. A test answers it itself. */
  origin?: OriginCli;
  /** Whether the GitHub CLI is signed in to a server. A test answers it itself. */
  github?: (host: string) => Promise<boolean>;
};
/** One repository on one server, as a service's adapter gets it. */
export type ServiceContext = {
  api: Api;
  site: string;
  host: string;
  repository: string;
  login: string;
  user?: string;
};

const pullServices: Partial<Record<ServiceId, (context: ServiceContext) => PullService>> = {
  gitlab: gitlabPulls,
  bitbucket: bitbucketPulls,
  bitbucketdc: dataCenterPulls,
  azure: azurePulls,
  forgejo: forgejoPulls,
  gitcafe: gitcafePulls,
  tanstack: tanstackPulls,
};
const issueServices: Partial<Record<ServiceId, (context: ServiceContext) => IssueService>> = {
  gitlab: gitlabIssues,
  azure: azureIssues,
  forgejo: forgejoIssues,
  gitcafe: gitcafeIssues,
  tanstack: tanstackIssues,
  linear: linearIssues,
  jira: jiraIssues,
};

const originUrl = (root: string) =>
  git(root, ["remote", "get-url", "origin"]).catch(() => {
    throw Error("No Git origin found. Open a repository that has one.");
  });

/** The account and repository a remote names. Nothing is sent to find out. */
export function resolveRemote(url: string, accounts: SavedAccount[]) {
  const remote = parseRemote(url);
  if (!remote) throw Error("The origin of this repository is not an address of a hosting service.");
  const found = accountFor(remote, accounts);
  if (found) return found;
  if (remote.host === originHost) throw Error("Cursor Origin has no issues here.");
  const service = serviceAt(remote.host);
  throw Error(
    service
      ? `Sign in to ${services[service].name} for ${remote.host} in Settings, Source control & issues.`
      : `${remote.host} is not a service W Code Bun knows. If it runs GitLab, Forgejo or Gitea, sign in to it in Settings, Source control & issues. For GitHub Enterprise, run gh auth login --hostname ${remote.host}.`,
  );
}

export function forges(
  db: Database,
  { secrets, request, origin: cli, github = onGitHub }: ForgeOptions,
) {
  const accounts = forgeAccounts(db, secrets, request);
  async function contextOf(account: SavedAccount, repository: string): Promise<ServiceContext> {
    const { site, login, user } = account;
    return { api: await accounts.open(account), site, host: hostOf(site), repository, login, user };
  }
  async function trackerSources(item: SavedAccount) {
    const sources = await sourcesOf(item.service, item.site, await accounts.open(item));
    return item.trackerAccount
      ? sources.map((src) => ({ ...src, account: item.trackerAccount }))
      : sources;
  }
  /** What a checkout's origin names, or undefined when it is on GitHub. */
  async function origin(root: string) {
    const url = await originUrl(root);
    if (githubRepository(url)) return;
    const remote = parseRemote(url);
    if (remote) await accounts.discover(remote.host);
    const saved = accounts.list();
    // A server that nobody signed in to here can be a GitHub Enterprise one that gh knows.
    if (remote && !accountFor(remote, saved) && !serviceAt(remote.host) && (await github(remote.host)))
      return;
    return resolveRemote(url, saved);
  }
  return {
    accounts,
    originStatus: () => originStatus(cli),
    async pulls(root: string): Promise<PullProvider | undefined> {
      // The CLI has its own sign-in, and only ever talks to Cursor.
      const remote = parseRemote(await originUrl(root));
      if (remote?.host === originHost) return pullsOf(await openOrigin(remote.path, cli));
      const found = await origin(root);
      if (!found) return;
      const service = pullServices[found.account.service];
      if (!service) throw Error(services[found.account.service].name + " has no pull requests here.");
      return pullsOf(service(await contextOf(found.account, found.repository)));
    },
    /** The issues of `scope`, or of the checkout's origin. Undefined when they are on GitHub. */
    async issues(root: string, scope?: IssueScope): Promise<IssueProvider | undefined> {
      const tracker = accounts
        .list()
        .find(
          (item) =>
            trackers.includes(item.service) &&
            hostOf(item.site) === scope?.host &&
            item.trackerAccount === scope?.account,
        );
      if (scope?.account && !tracker) throw Error("Reconnect this account in Source control & issues.");
      const found = tracker
        ? { account: tracker, repository: scope!.repository }
        : await origin(root).catch((error) => {
            if (scope?.host)
              throw Error(`Sign in to ${scope.host} in Settings, Source control & issues.`);
            throw error;
          });
      if (!found) return;
      const service = issueServices[found.account.service];
      if (!service) throw Error(services[found.account.service].name + " has no issues here.");
      return issuesOf(
        service(await contextOf(found.account, found.repository)),
        tracker?.trackerAccount,
      );
    },
    async sourcesFor(id: string) {
      const account = accounts.list().find((item) => item.id === id && trackers.includes(item.service));
      if (!account) throw Error("Connect this issue tracker first.");
      return trackerSources(account);
    },
    async sources(): Promise<IssueSource[]> {
      const signedIn = accounts.list().filter((account) => trackers.includes(account.service));
      const found = await Promise.allSettled(signedIn.map(trackerSources));
      const failed = found.find((result) => result.status === "rejected");
      if (failed && !found.some((result) => result.status === "fulfilled")) throw failed.reason;
      return found.flatMap((result, index) => {
        if (result.status !== "fulfilled") return [];
        const peers = signedIn.filter((account) => account.site === signedIn[index].site);
        if (peers.length < 2) return result.value;
        const number = peers.indexOf(signedIn[index]) + 1;
        return result.value.map((source) => ({ ...source, name: source.name + " · Account " + number }));
      });
    },
  };
}
