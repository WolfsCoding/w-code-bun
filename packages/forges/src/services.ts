// The services besides GitHub, as the page and the host both know them. Names, addresses and token
// scopes follow T3 Code's source control and issue tracker packages.
export type ServiceId =
  | "gitlab"
  | "bitbucketdc"
  | "bitbucket"
  | "azure"
  | "forgejo"
  | "gitcafe"
  | "tanstack"
  | "linear"
  | "jira";

export type Service = {
  name: string;
  /** What signing in shows, in the words of the service. */
  offers: string;
  /** The web address. Left out when every company has its own. */
  site?: string;
  /** Asks for the address. `site` is then only the suggestion. */
  address?: { label: string; placeholder: string };
  /** The token belongs to an email address. */
  email?: boolean;
  token: { label: string; hint: string; page?: string };
  /** Host names that only this service answers to, besides that of `site`. */
  aliases?: string[];
  /** Part of the host name of most servers that run it. Names the service, never selects one. */
  hostLabels?: string[];
};

const bitbucketScopes = [
  "read:user",
  "read:workspace",
  "read:repository",
  "write:repository",
  "admin:repository",
  "read:pipeline",
  "write:pipeline",
  "read:pullrequest",
  "write:pullrequest",
].map((scope) => scope + ":bitbucket");

export const services: Record<ServiceId, Service> = {
  gitlab: {
    name: "GitLab",
    offers: "Merge requests and issues, on gitlab.com or your own server.",
    site: "https://gitlab.com",
    address: { label: "Address", placeholder: "https://gitlab.com" },
    token: { label: "Personal access token", hint: "Needs the api scope." },
    aliases: ["altssh.gitlab.com"],
    hostLabels: ["gitlab"],
  },
  bitbucket: {
    name: "Bitbucket",
    offers: "Pull requests on bitbucket.org.",
    site: "https://bitbucket.org",
    email: true,
    token: {
      label: "API token",
      hint: "Needs to read your account, workspaces and repositories, and to read and write pull requests.",
      page:
        "https://id.atlassian.com/manage-profile/security/api-tokens?autofillToken=&appId=bitbucket&selectedScopes=" +
        encodeURIComponent(JSON.stringify(bitbucketScopes)) +
        "&expiryDays=30",
    },
    aliases: ["ssh.bitbucket.org", "altssh.bitbucket.org"],
  },
  bitbucketdc: {
    name: "Bitbucket Data Center",
    offers:
      "Add your Bitbucket server URL and an HTTP access token in Settings → Source control & issues.",
    address: { label: "Server URL", placeholder: "https://git.example.com/bitbucket" },
    token: {
      label: "HTTP access token",
      hint: "Needs repository write access. Publishing also requires project admin access.",
    },
    hostLabels: ["bitbucket"],
  },
  azure: {
    name: "Azure DevOps",
    offers: "Pull requests and work items of one organization.",
    address: { label: "Organization", placeholder: "https://dev.azure.com/acme" },
    token: {
      label: "Personal access token",
      hint: "Needs Code (Read & write) and Work Items (Read & write). Project and Team (Read) adds people to filter by.",
    },
  },
  forgejo: {
    name: "Forgejo",
    offers: "Pull requests and issues, on Codeberg or your own Forgejo or Gitea server.",
    site: "https://codeberg.org",
    address: { label: "Address", placeholder: "https://codeberg.org" },
    token: {
      label: "Access token",
      hint: "Needs to read your user, and to read and write repositories and issues.",
    },
    hostLabels: ["forgejo", "gitea"],
  },
  gitcafe: {
    name: "GitCafe",
    offers: "Pull requests and issues on git.cafe.",
    site: "https://git.cafe",
    token: {
      label: "Access token",
      hint: "Needs to read repositories, and to write pull requests and issues.",
    },
  },
  tanstack: {
    name: "TanStack Source",
    offers: "Pull requests and issues on source.tanstack.com.",
    site: "https://source.tanstack.com",
    token: {
      label: "Access token",
      hint: "Needs to read and write repositories.",
      page: "https://source.tanstack.com/settings/tokens",
    },
  },
  linear: {
    name: "Linear",
    offers: "Issues of a Linear workspace, for any project.",
    token: {
      label: "Personal API key",
      hint: "Needs to read and write.",
      page: "https://linear.app/settings/account/security",
    },
  },
  jira: {
    name: "Jira",
    offers: "Issues of a Jira Cloud site, for any project.",
    address: { label: "Site", placeholder: "https://acme.atlassian.net" },
    email: true,
    token: {
      label: "API token",
      hint: "Works with everything your Jira account can see.",
      page: "https://id.atlassian.com/manage-profile/security/api-tokens",
    },
  },
};
export const serviceIds = Object.keys(services) as ServiceId[];
/** These have issues but no code, so a Git remote never names them. */
export const trackers: ServiceId[] = ["linear", "jira"];

/** The Git host of Cursor Origin, which signs in through its own CLI. Its pages are on cursor.com. */
export const originHost = "origin.cursor.com";

/** What the page may know about a sign-in. The token itself stays on the host. */
export type ForgeAccount = {
  /** A sign-in managed by a CLI or the server environment. */
  source?: string;
  trackerAccount?: string;
  id: string;
  service: ServiceId;
  /** Web address without a trailing slash. Every request goes to this server or its fixed API. */
  site: string;
  /** The name an SSH remote uses for this server, when it differs. */
  sshHost?: string;
  /** Who the service said this is. */
  login: string;
};
export type SignIn = {
  service: ServiceId;
  address?: string;
  sshHost?: string;
  email?: string;
  accessToken?: boolean;
  token: string;
};

/** The short name of a site, such as `gitlab.com` or `linear.app/acme`. Links carry it. */
export const hostOf = (site: string) => site.replace(/^https?:\/\//, "");

const loopback = (hostname: string) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(hostname);

/** The address a sign-in is bound to. Throws what the user has to correct. */
export function siteOf(service: ServiceId, address = ""): string {
  const { name, site, address: field } = services[service];
  const typed = address.trim();
  if (!field) {
    if (site) return site;
    throw Error(name + " has no fixed address.");
  }
  if (!typed) throw Error(`Enter the ${field.label.toLowerCase()} of ${name}.`);
  const word = /^[a-z0-9-]+$/i.test(typed);
  const text =
    word && service === "jira"
      ? `https://${typed}.atlassian.net`
      : word && service === "azure"
        ? "https://dev.azure.com/" + typed
        : /^[a-z]+:\/\//i.test(typed)
          ? typed
          : "https://" + typed;
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password)
    throw Error("Enter an address such as " + field.placeholder + ".");
  if (url.protocol === "http:" && !loopback(url.hostname))
    throw Error("Use an https address. Your token would cross the network unprotected.");
  const path = url.pathname.replace(/\/+$/, "");
  if (service === "azure") {
    const organization =
      url.host === "dev.azure.com"
        ? path.split("/")[1]
        : /^([a-z0-9-]+)\.visualstudio\.com$/.exec(url.host)?.[1];
    if (!organization) throw Error("Enter an address such as " + field.placeholder + ".");
    return "https://dev.azure.com/" + organization.toLowerCase();
  }
  return service === "jira" ? url.origin : url.origin + path;
}

export const codeHosts = [
  "github",
  "origin",
  "gitlab",
  "gitcafe",
  "tanstack",
  "forgejo",
  "bitbucket",
  "bitbucketdc",
  "azure",
] as const;
export type CodeHost = (typeof codeHosts)[number];
export const hostLabel = (kind: CodeHost) =>
  kind === "github" ? "GitHub" : kind === "origin" ? "Cursor Origin" : services[kind].name;
export function offeredHosts(offered: Record<string, boolean>) {
  return codeHosts.filter((kind) => offered[kind] ?? kind === "github");
}

export function repositoryAddress(kind: CodeHost, site: string, repository: string) {
  const parts = repository
    .trim()
    .replace(/\.git$/i, "")
    .split("/");
  if (
    parts.length < 2 ||
    (kind !== "gitlab" && parts.length !== 2) ||
    parts.some((value) => !/^~?[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(value))
  )
    throw Error("Enter the repository as owner/name.");
  const [owner, name] = parts;
  const path = parts.join("/");
  const origin = site.replace(/\/+$/, "");
  if (kind === "bitbucketdc")
    return {
      clone: origin + "/scm/" + path + ".git",
      url:
        origin +
        (owner.startsWith("~") ? "/users/" + owner.slice(1) : "/projects/" + owner) +
        "/repos/" +
        name,
    };
  if (kind === "azure")
    return {
      clone: origin + "/" + owner + "/_git/" + name,
      url: origin + "/" + owner + "/_git/" + name,
    };
  const url = origin + "/" + (kind === "tanstack" ? "@" : "") + path;
  return { url, clone: url + ".git" };
}
