export type SearchOptions = {
  query: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
  include?: string;
  exclude?: string;
  useIgnore?: boolean;
  paths?: string[];
  replace?: string;
  preserveCase?: boolean;
};

export type SearchOccurrence = {
  // Replacement offsets refer to the unmodified source, even for clipped previews.
  start: number;
  end: number;
  // Editor coordinates use a 1-based column and UTF-16 length with LF line endings.
  column: number;
  length: number;
  replacement?: string;
};
export type SearchLine = {
  line: number;
  text: string;
  offset: number;
  clipped: boolean;
  occurrences: SearchOccurrence[];
};
export type SearchGroup = { path: string; version: string; lines: SearchLine[] };
export type SearchResults = { groups: SearchGroup[]; truncated: boolean };
