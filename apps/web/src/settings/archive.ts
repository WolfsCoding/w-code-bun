// Adapted from T3 Code's ArchivedThreadsPanel and paletteSearch. See licenses/t3code.txt.
import type { ArchiveEntry, Project } from "@w-code/contracts";
import { locate, lower, parseQuery, START, together } from "../palette/match";

export type ArchiveItem = ArchiveEntry & {
  key: string;
  machine: string;
  label: string;
  original: string;
  readOnly: boolean;
  stored: boolean;
};

/** Leave the login name out of searches, including Windows homes mounted in WSL. */
function searchPath(root: string) {
  return root
    .replaceAll("\\", "/")
    .replace(/^[a-z]:/i, "")
    .replace(/^\/+|\/+$/g, "")
    .replace(/^(?:(?:var\/)?home\/[^/]+|(?:mnt\/.\/)?users\/[^/]+|root)(?:\/|$)/i, "");
}

// A single edit at a word start. For short words prefer swaps and missing letters,
// and never treat a different pull request number as a typo.
function typo(token: string, word: string) {
  const size = token.length;
  if (size < 3 || !/\p{L}/u.test(token) || word.length < size - 1) return false;
  let at = 0;
  while (at < size && token[at] === word[at]) at++;
  if (at === size) return true;
  if (at === 0 && size <= 3) return false;
  if (
    token[at] === word[at + 1] &&
    token[at + 1] === word[at] &&
    word.startsWith(token.slice(at + 2), at + 2)
  )
    return true;
  if (!at) return false;
  if (word.startsWith(token.slice(at), at + 1)) return true;
  return (
    size > 4 &&
    (word.startsWith(token.slice(at + 1), at) || word.startsWith(token.slice(at + 1), at + 1))
  );
}

function searchFields(thread: ArchiveItem, name: string, multiple: boolean) {
  return [
    thread.title,
    name,
    thread.branch,
    multiple ? thread.label : undefined,
    ...(thread.pullRequests?.flatMap((pull) => [`#${pull.number} ${pull.title}`, pull.head]) ?? []),
    ...(thread.issues?.map((issue) => `${issue.key ?? "#" + issue.number} ${issue.title}`) ?? []),
  ].flatMap((value) => {
    if (!value) return [];
    const text = value.normalize("NFC");
    return [{ text, folded: lower(text) }];
  });
}

function filterProject(
  threads: ArchiveItem[],
  project: Project,
  search: string,
  multiple: boolean,
  projects: Map<string, Project>,
) {
  const term = lower(search.trim().normalize("NFC"));
  const includes = (value: string) => lower(value.normalize("NFC")).includes(term);
  if (!term || includes(project.name)) return threads;
  const query = parseQuery(search);
  if (!query.words.length) return [];
  let strong = false;
  function matches(thread: ArchiveItem, typos: boolean) {
    const actual = projects.get(thread.project)!;
    if (
      includes(actual.name) ||
      includes(searchPath(actual.root)) ||
      (multiple && includes(thread.label))
    ) {
      strong = true;
      return true;
    }
    const fields = searchFields(thread, project.name, multiple);
    if (query.exact) return fields.some(({ text, folded }) => together(text, folded, query));
    let weak = false;
    for (const token of query.words) {
      const best = Math.max(
        ...fields.map(({ text, folded }) => locate(text, folded, token)?.quality ?? 0),
      );
      if (best >= START) continue;
      weak = true;
      if (best) continue;
      const found = fields.some(({ text, folded }) => {
        if (token.length >= 4 && folded.replace(/[^\p{L}\p{N}]+/gu, "").includes(token)) return true;
        if (!typos) return false;
        const words = text.split(/[^\p{L}\p{N}]+|(?<=\p{Ll})(?=\p{Lu})/u);
        return words.some((word) => typo(token, lower(word)));
      });
      if (!found) return false;
    }
    if (!weak) strong = true;
    return true;
  }
  // Strong hits suppress the typo pass only in their own project. Never reorder by relevance.
  const direct = threads.filter((thread) => matches(thread, false));
  return strong || query.exact ? direct : threads.filter((thread) => matches(thread, true));
}

export function archiveGroups(
  projects: Project[],
  threads: ArchiveItem[],
  query: string,
  multiple = false,
  logical = new Map<string, Project>(),
) {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const byProject = Map.groupBy(threads, (thread) => thread.project);
  const groups = new Map<Project, ArchiveItem[]>();
  for (const project of projects) {
    const items = byProject.get(project.id);
    if (!items) continue;
    const lead = logical.get(project.id) ?? project;
    const existing = groups.get(lead);
    if (existing) existing.push(...items);
    else groups.set(lead, items);
  }
  let first = 0;
  return [...groups].flatMap(([project, items]) => {
    const matches = filterProject(items, project, query, multiple, byId);
    if (!matches.length) return [];
    matches.sort(
      (a, b) => (b.archivedAt ?? b.updated) - (a.archivedAt ?? a.updated) || b.id.localeCompare(a.id),
    );
    const group = { project, threads: matches, first };
    first += matches.length;
    return [group];
  });
}
