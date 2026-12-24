import type { IBuffer, Terminal } from "@xterm/xterm";
import { pattern } from "../chat/reply/find";

/** Where a match starts in the buffer, and how many cells it covers. */
export type Match = { x: number; y: number; length: number };

/** The cell of each character in some rows, as `translateToString` puts them together. */
function cellsOf(buffer: IBuffer, first: number, end: number, cols: number) {
  const cells: { x: number; y: number; width: number }[] = [];
  let cell = buffer.getNullCell();
  for (let y = first; y < end; y++) {
    const line = buffer.getLine(y)!;
    for (let x = 0; x < cols; x++) {
      cell = line.getCell(x, cell) ?? cell;
      const width = cell.getWidth();
      if (!width) continue;
      for (let i = cell.getChars().length || 1; i; i--) cells.push({ x, y, width });
    }
  }
  return cells;
}

/** The matches in the output, oldest first. A line the terminal wrapped is searched as one. */
export function findMatches(
  { buffer: { active }, cols }: Pick<Terminal, "buffer" | "cols">,
  query: string,
): Match[] {
  const find = pattern(query);
  const found: Match[] = [];
  if (!find) return found;
  const read = (y: number) => active.getLine(y)!.translateToString(false, 0, cols);
  for (let first = 0, end = 0; first < active.length; first = end) {
    let text = read(end++);
    while (active.getLine(end)?.isWrapped) text += read(end++);
    const matches = [...text.matchAll(find)];
    if (!matches.length) continue;
    const cells = cellsOf(active, first, end, cols);
    for (const { index, 0: match } of matches) {
      const from = cells[index];
      const to = cells[index + match.length - 1];
      found.push({
        x: from.x,
        y: from.y,
        length: (to.y - from.y) * cols + to.x + to.width - from.x,
      });
    }
  }
  return found;
}

/** The match after a place, or before it, going around at the ends. -1 without matches. */
export function nextMatch(matches: Match[], from: { x: number; y: number } | undefined, by: 1 | -1) {
  const side = ({ x, y }: Match) => (from ? Math.sign(y - from.y || x - from.x) : 0);
  if (by === 1)
    return Math.max(
      matches.length ? 0 : -1,
      matches.findIndex((match) => side(match) > 0),
    );
  const before = matches.findLastIndex((match) => side(match) < 0);
  return before < 0 ? matches.length - 1 : before;
}

/** The rows at the top that the find bar can cover. */
const covered = 2;
/** Selects a match, which is how it is marked, and scrolls it into view. */
export function reveal(term: Terminal, { x, y, length }: Match) {
  term.select(x, y, length);
  const { viewportY } = term.buffer.active;
  if (y < viewportY + covered || y >= viewportY + term.rows)
    term.scrollToLine(Math.max(0, y - Math.floor(term.rows / 2)));
}
