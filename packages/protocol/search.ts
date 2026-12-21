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

// Offsets are UTF-16 indices in the versioned source, independent of preview clipping.
export type SearchOccurrence = { start: number; end: number; replacement?: string };
export type SearchLine = {
  line: number;
  text: string;
  offset: number;
  clipped: boolean;
  occurrences: SearchOccurrence[];
};
export type SearchGroup = { path: string; version: string; lines: SearchLine[] };
export type SearchResults = { groups: SearchGroup[]; truncated: boolean };
