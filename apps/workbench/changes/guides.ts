// W Code's indent guides. A level is one indent step. A blank line takes its
// level from the lines around it, and the bright guide marks the block the
// caret is in, or the block that opens on the caret's line.
export function guideLevels(lines: string[], size: number) {
  const columns = lines.map((text) => {
    let indent = 0;
    for (const char of text) {
      if (char === " ") indent++;
      else if (char === "\t") indent += size - (indent % size);
      else return indent;
    }
    return -1;
  });
  return columns.map((indent, i) => {
    if (indent >= 0) return Math.ceil(indent / size);
    const above = columns.findLast((other, j) => j < i && other >= 0) ?? -1;
    const below = columns.find((other, j) => j > i && other >= 0) ?? -1;
    if (above < 0 || below < 0) return 0;
    return above === below ? Math.ceil(below / size) : 1 + Math.floor(Math.min(above, below) / size);
  });
}

export function activeGuide(levels: number[], line: number) {
  const level = (number: number) => levels[number - 1] ?? -1;
  let start = line,
    end = line,
    indent = level(line),
    up = true,
    down = true,
    distance = 2;
  if (indent < 0) return;
  if (level(line + 1) === indent + 1) [up, start, end, indent] = [false, line + 1, line + 1, indent + 1];
  else if (level(line - 1) === indent + 1)
    [down, start, end, indent] = [false, line - 1, line - 1, indent + 1];
  else distance = 1;
  if (!indent) return;
  for (; up || down; distance++) {
    if (up && level(line - distance) >= indent) start = line - distance;
    else up = false;
    if (down && level(line + distance) >= indent) end = line + distance;
    else down = false;
  }
  return { start, end, level: indent };
}
