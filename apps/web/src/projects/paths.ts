// Paths and addresses in the Add project dialog, adapted from T3 Code's
// packages/client-runtime/src/{state/projects,state/filesystem,operations/projects}.ts.
import { projectFolderName } from "@w-code/contracts/project";
import { cloneUrlRepositoryPath } from "./clonePath";
import { lower } from "../palette/match";

const isWindowsPath = (path: string) => /^[a-z]:([\\/]|$)/i.test(path) || path.startsWith("\\\\");
const separatorOf = (path: string) => (isWindowsPath(path) ? "\\" : "/");
const endsInSeparator = (path: string) => (isWindowsPath(path) ? /[\\/]$/ : /\/$/).test(path);

/** Whether a query is a path to browse and not a name to search for. */
export const isPath = (query: string) =>
  query.startsWith("/") || query.startsWith("~/") || isWindowsPath(query);

/** `path` with the separator that makes it a folder to look into. */
export const asFolder = (path: string) => (endsInSeparator(path) ? path : path + separatorOf(path));

/** Splits a typed path into the folder it is in and the start of a name in that folder. */
export function splitPath(query: string) {
  const path = /^[a-z]:$/i.test(query) ? query + "\\" : query;
  const end = isWindowsPath(path)
    ? Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
    : path.lastIndexOf("/");
  return { folder: path.slice(0, end + 1), name: path.slice(end + 1) };
}

/** The folder above `folder`, or undefined at a root. */
export function parentFolder(folder: string) {
  const path = folder.replace(isWindowsPath(folder) ? /[\\/]+$/ : /\/+$/, "");
  if (!path || path === "~" || /^[a-z]:$/i.test(path)) return;
  // \\server\share is a root too.
  if (/^\\\\[^\\/]*([\\/][^\\/]*)?$/.test(path)) return;
  return splitPath(path).folder;
}

/** Where browsing starts. The setting can name a folder below the home folder, like `code/work`. */
export function startFolder(setting: string) {
  const path = setting.trim().replace(/^~\\/, "~/");
  if (!path || path === "~") return "~/";
  return asFolder(isPath(path) ? path : "~/" + path);
}

function rank(name: string, query: string) {
  const at = name.indexOf(query);
  if (name === query) return 0;
  if (at === 0) return 1;
  if (at > 0) return /[ \-_.]/.test(name[at - 1]) ? 2 : 3;
  let next = 0;
  for (const char of name) if (char === query[next]) next++;
  return next === query.length ? 4 : undefined;
}

/** The folders that match a name being typed, best match first. Hidden ones show after a dot. */
export function matchFolders(folders: readonly string[], query: string) {
  const shown = folders.filter((name) => query.startsWith(".") || !name.startsWith("."));
  if (!query) return shown;
  return shown
    .flatMap((name) => {
      const score = rank(lower(name), lower(query));
      return score === undefined ? [] : [{ name, score }];
    })
    .sort((a, b) => a.score - b.score)
    .map(({ name }) => name);
}

/** The folder with exactly this name. Windows does not tell cases apart. */
export function exactFolder(folders: readonly string[], name: string, path: string) {
  const same = (other: string) => other.toLowerCase() === name.toLowerCase();
  return (
    folders.find((other) => other === name) ?? (isWindowsPath(path) ? folders.find(same) : undefined)
  );
}

/** What Tab completes: the only folder that starts with `query`, or what the matches share. */
export function completeFolder(folders: readonly string[], query: string) {
  const [first, ...rest] = matchFolders(folders, query).filter((name) =>
    lower(name).startsWith(lower(query)),
  );
  if (first === undefined) return;
  if (!rest.length) return { name: first, whole: true };
  let length = first.length;
  for (const name of rest)
    while (!name.toLowerCase().startsWith(first.slice(0, length).toLowerCase())) length--;
  return length > query.length ? { name: first.slice(0, length), whole: false } : undefined;
}

/**
 * What a path field holds after a change. A full path pasted after the text already there replaces
 * it, and the quotes a file manager copies along are dropped.
 */
export function pastedPath(previous: string, next: string) {
  const typed = next.startsWith(previous)
    ? next.length === previous.length + 1
    : previous.startsWith(next);
  if (typed) return next;
  const rest = next.startsWith(previous) ? next.slice(previous.length) : next;
  const path = rest.trim().replace(/^(["'])(.*)\1$/, "$2");
  return isPath(path) ? path : next;
}

/** `owner/name` in a GitHub address, or the text itself. */
export function repositoryName(text: string) {
  const address = /^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:)([^/\s]+\/[^/?#\s]+)/i;
  return (address.exec(text.trim())?.[1] ?? text.trim()).replace(/\.git$/i, "");
}

/** The repository in the address of one of its pages on GitLab, Bitbucket, Codeberg or Azure DevOps. */
const repositoryPage = new RegExp(
  [
    /^https?:\/\/[^/\s]+\/(?!groups\/)[^\s?#]+?(?=\/-\/)/,
    /^https:\/\/(?:bitbucket|codeberg)\.org\/(?!(?:org|user|-)\/)[^/\s]+\/(?!workspace\/)[^/?#\s]+(?=[/?#])/,
    /^https:\/\/(?:[^/@\s]+@)?dev\.azure\.com\/[^\s?#]+?\/_git\/(?!_)[^/?#\s]+(?=[/?#])/,
  ]
    .map(({ source }) => source)
    .join("|"),
  "i",
);
/** The address to clone from. `owner/name` and the address of a page are repositories too. */
export function cloneUrl(text: string) {
  const url = text.trim();
  const page = repositoryPage.exec(url)?.[0];
  if (page) return page;
  const shorthand = /^[a-z0-9][a-z0-9-]*\/[a-z0-9._-]+$/i.test(url);
  return shorthand || /^https?:\/\/(?:www\.)?github\.com\/[^/\s]+\/[^/?#\s]+/i.test(url)
    ? `https://github.com/${repositoryName(url)}.git`
    : url;
}

/** The folder name a clone gets, or "" when the address names no repository. */
export function cloneName(url: string) {
  const path = url
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "");
  const name = path.split(/[/\\:]/).findLast((part) => part.trim()) ?? "";
  const folder = name.trim().replace(/\.git$/i, "");
  return /^\.*$/.test(folder) ? "" : folder;
}

/** Only the initial suggestion uses the host layout. Browsing keeps the leaf name. */
export function clonePath(url: string, ghq: boolean) {
  return (ghq && cloneUrlRepositoryPath(url)) || cloneName(url);
}

export function cloneDestination(folder: string, url: string, ghq: boolean) {
  const name = clonePath(url, ghq).replaceAll("/", separatorOf(folder));
  return cloneFolder(folder, name);
}

/** The clone's own folder in `folder`, which can be that folder when it already has the name. */
export function cloneFolder(folder: string, name: string) {
  const own = folder.replace(/[\\/]+$/, "").toLowerCase();
  return name && own.endsWith(separatorOf(folder) + name.toLowerCase())
    ? folder
    : asFolder(folder) + name;
}

export const newProjectPath = (root: string, name: string) => asFolder(root) + projectFolderName(name);
