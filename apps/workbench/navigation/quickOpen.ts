import { compareItems, prepareQuery, scoreItem, type Item, type Match, type Score } from "./fuzzy";

export type FilePick = {
  path: string;
  label: string;
  description?: string;
  section?: string;
  labelMatch?: Match[];
  descriptionMatch?: Match[];
};
export type Range = { line: number; column?: number };

const MAX_RESULTS = 512;
const LINE_COLON = /\s?[#:(](?:line )?(\d*)(?:[#:,](\d*))?(?:-(\d*)(?:[#:,](\d*))?)?\)?:?\s*$/;

// W Code strips a ":line[:column]" suffix before ranking and keeps the range for Enter.
export function splitRange(value: string): { filter: string; range?: Range } {
  const match = LINE_COLON.exec(value);
  if (!match) return { filter: value };
  const line = Number.parseInt(match[1], 10);
  const column = Number.parseInt(match[2] ?? "", 10);
  if (Number.isNaN(line) && match[1] !== "") return { filter: value };
  return {
    filter: value.slice(0, match.index),
    range: Number.isNaN(line)
      ? { line: 1 }
      : { line, column: Number.isNaN(column) ? undefined : column },
  };
}

function item(path: string): Item & { path: string } {
  const slash = path.lastIndexOf("/");
  return slash < 0
    ? { path, label: path }
    : { path, label: path.slice(slash + 1), description: path.slice(0, slash) };
}

function rank(
  paths: string[],
  query: ReturnType<typeof prepareQuery>,
  fuzzy: boolean,
  labelOnly: boolean,
) {
  const scored: { shown: FilePick; scoring: Item; score: Score }[] = [];
  for (const path of paths) {
    const shown = item(path);
    // History matches on the name only, unless the query contains a path separator.
    const scoring = labelOnly ? { label: shown.label, path } : shown;
    const score = scoreItem(scoring, query, fuzzy);
    if (score.score) scored.push({ shown, scoring, score });
  }
  return scored
    .sort((a, b) => compareItems(a.scoring, b.scoring, a.score, b.score, query))
    .map(({ shown, score }) => ({
      ...shown,
      labelMatch: score.labelMatch,
      descriptionMatch: score.descriptionMatch,
    }));
}

function sectioned(picks: FilePick[], section: string) {
  return picks.map((pick, i) => (i ? pick : { ...pick, section }));
}

export function filePicks(value: string, recent: string[], files: string[]): FilePick[] {
  const query = prepareQuery(splitRange(value).filter.trim());
  if (!query.normalized) return sectioned(recent.map(item), "recently opened");
  const history = rank(recent, query, false, !query.containsPathSeparator);
  const seen = new Set(history.map((pick) => pick.path));
  const results = rank(
    files.filter((path) => !seen.has(path)),
    query,
    true,
    false,
  ).slice(0, MAX_RESULTS);
  return [...sectioned(history, "recently opened"), ...sectioned(results, "file results")];
}
