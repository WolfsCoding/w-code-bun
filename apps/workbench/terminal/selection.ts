import type { Terminal } from "@xterm/xterm";

/** The selected output without the blank lines around it, and which rows it is in. */
export function selectedOutput(term: Pick<Terminal, "getSelection" | "getSelectionPosition">) {
  const place = term.getSelectionPosition();
  const lines = term.getSelection().split(/\r?\n/);
  const first = lines.findIndex((line) => line.trim());
  if (!place || first < 0) return;
  const last = lines.findLastIndex((line) => line.trim());
  return {
    text: lines.slice(first, last + 1).join("\n"),
    from: place.start.y + 1 + first,
    // Counted from the end, since a line that wraps is one line in more rows.
    to: place.end.y + 1 - (lines.length - 1 - last),
  };
}
export type Output = NonNullable<ReturnType<typeof selectedOutput>>;

export const outputName = (label: string, { from, to }: Output) =>
  `Terminal ${label} ${from === to ? "line " + from : `lines ${from}-${to}`}.txt`;
