import type { PullRef } from "@w-code/pulls/model";
import { serviceAt } from "./remote";
import { originHost } from "./services";

/** The pull request a web address of a service names. Those on github.com are not read here. */
export function pullAddress(text: string, shown?: string): PullRef | null {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (url?.protocol !== "https:" || url.username) return null;
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  const { host } = url;
  const read = (pattern: RegExp, name = host): PullRef | null => {
    const match = pattern.exec(path);
    const number = Number(match?.at(-1));
    return match && Number.isSafeInteger(number)
      ? { host: name, repository: match.slice(1, -1).join("/"), number }
      : null;
  };
  // Only GitLab puts `/-/` in front, so its own servers need no known name.
  const gitlab = read(/^\/(.+?)\/-\/merge_requests\/([1-9]\d*)(?:\/|$)/);
  if (gitlab) return gitlab;
  if (host === "cursor.com")
    return read(/^\/codebase\/([^/]+)\/([^/]+)\/pull\/([1-9]\d*)(?:\/|$)/, originHost);
  switch (serviceAt(host)) {
    case "bitbucket":
      return read(/^\/([^/]+)\/([^/]+)\/pull-requests\/([1-9]\d*)(?:\/|$)/);
    case "azure": {
      const [, organization] = path.split("/");
      path = path.slice(organization.length + 1);
      return read(
        /^\/([^/]+)\/_git\/([^/]+)\/pullrequest\/([1-9]\d*)(?:\/|$)/i,
        host + "/" + organization.toLowerCase(),
      );
    }
    case "forgejo":
    case "gitcafe":
      return read(/^\/([^/]+)\/([^/]+)\/pulls?\/([1-9]\d*)(?:\/|$)/);
    case "tanstack":
      return read(/^\/@?([^/]+)\/([^/]+)\/pull\/([1-9]\d*)(?:\/|$)/);
    // A GitHub Enterprise server can have any name, so others count only while they are shown.
    default:
      if (host !== shown && !/(^|\.)github\.|\.ghe\.com$/.test(host)) return null;
      return read(/^\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)(?:\/|$)/);
  }
}
