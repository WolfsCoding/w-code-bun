export const maxRows = 200_000;
export const maxColumns = 200;

export type Table = {
  rows: string[][];
  /** The most cells a row has, up to the limit. */
  columns: number;
  /** Whether rows or columns were left out. */
  cut: boolean;
};

/** The first line that tells Excel the separator. It is not part of the table. */
const directive = /^\ufeff?"?sep=([^\r\n])"?(?:\r?\n|$)/i;

/** Reads comma or tab separated values. A quote that is never closed ends with its line. */
export function parseTable(text: string, separator: string): Table {
  const rows: string[][] = [];
  let row: string[] = [];
  let columns = 0;
  let cut = false;
  let at = directive.exec(text)?.[0].length ?? (text.charCodeAt(0) === 0xfeff ? 1 : 0);
  // Once no quote closes any more, looking again from every later quote would take forever.
  let quotes = true;
  function add(cell: string) {
    if (row.length < maxColumns) row.push(cell);
    else cut = true;
  }
  while (at < text.length) {
    let cell = "";
    if (quotes && text[at] === '"') {
      let end = at + 1;
      let from = end;
      while (true) {
        end = text.indexOf('"', end);
        if (end < 0 || text[end + 1] !== '"') break;
        cell += text.slice(from, end + 1);
        from = end += 2;
      }
      if (end < 0) {
        quotes = false;
        cell = "";
      } else {
        cell += text.slice(from, end);
        at = end + 1;
      }
    }
    let end = at;
    while (end < text.length && text[end] !== separator && text[end] !== "\n" && text[end] !== "\r")
      end++;
    add(cell + text.slice(at, end));
    at = end;
    if (text[at] === separator) {
      at++;
      // A separator at the very end leaves an empty last cell.
      if (at < text.length) continue;
      add("");
    } else if (text[at] === "\r" && text[at + 1] === "\n") at += 2;
    else at++;
    columns = Math.max(columns, row.length);
    rows.push(row);
    row = [];
    if (rows.length === maxRows && at < text.length) return { rows, columns, cut: true };
  }
  return { rows, columns, cut };
}

/** `sep=;` on the first line, a tab in a `.tsv`, or the likeliest of the usual ones. */
export function separatorOf(text: string, path: string) {
  const [, told] = directive.exec(text) ?? [];
  if (told) return told;
  if (/\.tsv$/i.test(path)) return "\t";
  const line = /^\ufeff?[\r\n]*([^\r\n]*)/.exec(text.slice(0, 10_000))![1].replace(/"[^"]*"/g, "");
  const count = (separator: string) => line.split(separator).length;
  return [",", ";", "\t", "|"].reduce((best, next) => (count(next) > count(best) ? next : best));
}
