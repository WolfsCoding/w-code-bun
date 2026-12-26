/** A web address, or text that may name a file. Only the host can tell whether it does. */
export type LinkMatch = { start: number; end: number } & (
  { url: string } | { path: string; line?: number; column?: number }
);

const urls = /https?:\/\/[^\s"'`<>“”]+/gi;
const quotes = /(["'`])((?:(?!\1).){1,400})\1((?::\d+){0,2})/g;
const tokens = /[^\s"'`<>|*?“”]+/g;
// `:12:5`, `(12,5)` and `#L12C5` right after a path. A digit, letter or slash after it makes it
// part of a name, such as `app(1).ts` or `a:1b`.
const position =
  /^(.+?)(?::(\d+)(?::(\d+))?|\((\d+)(?:[,:] ?(\d+))?\)|#L(\d+)(?:C(\d+))?)(?![\p{L}\p{N}_.\\/])/u;
const drive = /^[A-Za-z]:(?=[\\/])/;
const looksLikePath = /[\\/]|\.[\p{L}\p{N}]|:\d/u;
// Python, PHP and shells name the line after the path, and .NET prints `file.cs:line 12`.
const lineAfter = /^(?:(?:["'`]?,? (?:on )?line |: line )(\d+)\b|: (\d+): )/;

const opener: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
/** Drops the punctuation of the sentence or the brackets around a link. */
function trimEnd(text: string) {
  let end = text.length;
  for (; end; end--) {
    const last = text[end - 1];
    if (/[.,;:!?…]/.test(last)) continue;
    const open = opener[last];
    const body = text.slice(0, end);
    if (!open || body.split(open).length >= body.split(last).length) break;
  }
  return text.slice(0, end);
}

const number = (...values: (string | undefined)[]) => {
  const value = values.find((item) => item !== undefined);
  return value === undefined ? undefined : Number(value);
};

/**
 * Finds the links in a line of terminal output. Paths can overlap and are ordered by how much
 * they claim, so the first one that is a file wins. `folder` is one whose name may hold spaces.
 */
export function findLinks(text: string, folder: string): LinkMatch[] {
  const found: LinkMatch[] = [];
  const taken: { start: number; end: number }[] = [];
  for (const match of text.matchAll(urls)) {
    const url = trimEnd(match[0]);
    if (!URL.canParse(url)) continue;
    const link = { start: match.index, end: match.index + url.length, url };
    found.push(link);
    taken.push(link);
  }
  const free = (start: number, end: number) =>
    !taken.some((other) => start < other.end && other.start < end);
  function add(start: number, path: string, end: number, line?: number, column?: number) {
    if (path && free(start, end)) found.push({ start, end, path, line, column });
  }
  /** Reads `raw`, which starts at `start`, as a path with or without a position. */
  function read(start: number, raw: string) {
    const after = text.slice(start + raw.length);
    const net = raw.endsWith(":line") && /^ (\d+)\b/.exec(after);
    if (net) return add(start, raw.slice(0, -5), start + raw.length + net[0].length, Number(net[1]));
    const at = position.exec(raw);
    if (at) {
      const [all, path, l1, c1, l2, c2, l3, c3] = at;
      add(start, path, start + all.length, number(l1, l2, l3), number(c1, c2, c3));
    }
    const whole = trimEnd(raw);
    if (!looksLikePath.test(whole)) return;
    const [, named, bare] = lineAfter.exec(text.slice(start + whole.length)) ?? [];
    add(start, whole, start + whole.length, number(named, bare));
    // `grep` without line numbers prints `file.ts:text`, and compilers print `error:file.ts`.
    const skip = drive.exec(whole)?.[0].length ?? 0;
    const colon = whole.indexOf(":", skip);
    if (colon > 0) add(start, whole.slice(0, colon), start + colon);
    // `git diff` puts a/ and b/ before paths.
    if (/^[ab]\//.test(whole)) add(start + 2, whole.slice(2), start + whole.length);
  }

  for (const { index, 1: quote, 2: path, 3: place } of text.matchAll(quotes)) {
    if (!looksLikePath.test(path)) continue;
    const [, line, column] = /^:(\d+)(?::(\d+))?/.exec(place) ?? [];
    const start = index + 1;
    const end = start + path.length;
    if (line) add(start, path, end + quote.length + place.length, number(line), number(column));
    else read(start, path);
  }
  const parts = folder.split(/[\\/]+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (/\s/.test(folder))
    for (const { index, 0: raw } of text.matchAll(
      new RegExp(parts.join("[\\\\/]+") + "[\\\\/][^\\s\"'`<>|*?“”]+", "gi"),
    ))
      read(index, raw);
  for (const { index, 0: token } of text.matchAll(tokens)) {
    const lead = /^[([{=,:;]*/.exec(token)![0].length;
    read(index + lead, token.slice(lead));
    // `--file=src/a.ts`, `file:src/a.ts` and `at fn(src/a.ts:1:2)`.
    const inner = /^[\w-]+[=:(](?![\\/\d])/.exec(token.slice(lead));
    if (inner) read(index + lead + inner[0].length, token.slice(lead + inner[0].length));
  }
  return found;
}

/** Puts the readings of the same text together, each group in the order they were found. */
export function groupLinks(links: LinkMatch[]) {
  const groups: { start: number; end: number; links: LinkMatch[] }[] = [];
  for (const link of links.toSorted((a, b) => a.start - b.start)) {
    const last = groups.at(-1);
    if (last && link.start < last.end) {
      last.end = Math.max(last.end, link.end);
      last.links.push(link);
    } else groups.push({ start: link.start, end: link.end, links: [link] });
  }
  return groups.map((group) => links.filter((link) => group.links.includes(link)));
}

/**
 * The folder a Windows shell prompt shows, or undefined when the line is no prompt. The path
 * prompt drops folders from the front to stay short, and those are taken from `root`.
 */
export function promptFolder(text: string, root: string) {
  const chips = /^\ue0b6 (.+?) \ue0b4 ❯/.exec(text)?.[1].split(" \ue0b0 ");
  if (chips) {
    if (/^(?:[A-Za-z]:|\\\\.+)$/.test(chips[0])) return chips.join("\\") + "\\";
    const shown = chips.filter((chip) => !chip.startsWith("…"));
    const parts = root.split(/[\\/]+/);
    let shared = shown.length;
    while (shown.slice(0, shared).join("\\") !== parts.slice(parts.length - shared).join("\\")) shared--;
    return [...parts, ...shown.slice(shared)].join("\\");
  }
  return /^(?:PS )?((?:[A-Za-z]:\\|\\\\)[^<>|"*?\r\n]*)>/.exec(text)?.[1];
}
