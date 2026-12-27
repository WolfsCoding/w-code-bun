import { hostOf, serviceIds, services, type ForgeAccount, type ServiceId } from "./services";

export type Remote = {
  /** With the port for HTTP. An SSH port says nothing about the web address. */
  host: string;
  path: string;
  ssh: boolean;
};

function split(remote: string) {
  const text = remote.trim();
  if (text.includes("://")) {
    const url = URL.canParse(text) ? new URL(text) : undefined;
    if (!url || !/^(https?|ssh):$/.test(url.protocol)) return;
    const ssh = url.protocol === "ssh:";
    return { ssh, host: ssh ? url.hostname : url.host, path: url.pathname };
  }
  // Git reads `host:path` as SSH, except for a drive letter.
  const scp = /^(?:[^@/\\:\s]+@)?([^@/\\:\s]{2,}):(.+)$/.exec(text);
  return scp ? { ssh: true, host: scp[1], path: scp[2] } : undefined;
}

/** Azure DevOps has five spellings of a repository. This is `organization/project/repository`. */
function azurePath(host: string, parts: string[]) {
  const old = /^([a-z0-9-]+)\.visualstudio\.com$/.exec(host)?.[1];
  if (host === "ssh.dev.azure.com" || old === "vs-ssh")
    return parts[0] === "v3" && parts.length === 4 ? parts.slice(1) : undefined;
  if (host !== "dev.azure.com" && !old) return;
  const [organization, ...rest] = old ? [old, ...parts] : parts;
  if (rest[0]?.toLowerCase() === "defaultcollection") rest.shift();
  // A project's first repository has its name, and the address leaves the project out.
  if (rest[0] === "_git" && rest.length === 2) return [organization, rest[1], rest[1]];
  return rest[1] === "_git" && rest.length === 3 ? [organization, rest[0], rest[2]] : undefined;
}

/** Reads what a Git remote names. It decides nothing about where a request goes. */
export function parseRemote(remote: string): Remote | null {
  const found = split(remote);
  if (!found) return null;
  const host = found.host.toLowerCase();
  if (!/^[a-z0-9.-]+(:\d+)?$/.test(host)) return null;
  let parts;
  try {
    parts = found.path
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .map(decodeURIComponent);
  } catch {
    return null;
  }
  const last = parts.length - 1;
  parts[last] = parts[last].replace(/\.git$/i, "");
  if (parts.some((part) => /^\.{0,2}$/.test(part) || /[/\\\p{Cc}]/u.test(part))) return null;
  if (/(^|\.)dev\.azure\.com$|\.visualstudio\.com$/.test(host)) {
    const path = azurePath(host, parts);
    return path
      ? {
          ssh: found.ssh,
          host: "dev.azure.com",
          path: [path[0].toLowerCase(), ...path.slice(1)].join("/"),
        }
      : null;
  }
  const service = serviceIds.find((id) => services[id].aliases?.includes(host));
  if (service === undefined && host === "source.tanstack.com") parts[0] = parts[0].replace(/^@/, "");
  return {
    ssh: found.ssh,
    host: service ? hostOf(services[service].site!) : host,
    path: parts.join("/"),
  };
}

/**
 * The sign-in for a remote, and the repository on that server. Only an exact match of an address
 * the user signed in to counts, so a changed remote finds another account or none.
 */
export function accountFor<T extends ForgeAccount>(remote: Remote, accounts: T[]) {
  for (const account of accounts) {
    const site = new URL(account.site);
    const under = site.pathname.replace(/^\/|\/$/g, "");
    // SSH addresses leave out the folder a server is mounted at, except on Azure DevOps.
    const prefix = under && (!remote.ssh || account.service === "azure") ? under + "/" : "";
    const same = remote.ssh
      ? remote.host === site.hostname || remote.host === account.sshHost
      : remote.host === site.host;
    if (same && remote.path.startsWith(prefix) && remote.path.length > prefix.length)
      return {
        account,
        repository:
          account.service === "bitbucketdc"
            ? remote.path.slice(prefix.length).replace(/^scm\//i, "")
            : remote.path.slice(prefix.length),
      };
  }
}

/** The service a host name belongs to, or most likely belongs to. For words only. */
export function serviceAt(host: string): ServiceId | undefined {
  const name = host.replace(/:\d+$/, "");
  if (name === "dev.azure.com") return "azure";
  return serviceIds.find((id) => {
    const { site, hostLabels } = services[id];
    return (
      (site && hostOf(site) === name) || hostLabels?.some((label) => name.split(".").includes(label))
    );
  });
}
