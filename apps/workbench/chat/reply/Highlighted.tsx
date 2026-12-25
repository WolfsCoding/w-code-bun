import { memo, useMemo } from "react";
import { lineStarts } from "../../../../packages/editor/model";
import { syntax, type Token } from "../../../../packages/editor/syntax";

type Run = { text: string; kind?: string };
/** How many lines are painted together. */
const chunk = 40;

function runsOf(text: string, start: number, end: number, tokens: Token[]) {
  const runs: Run[] = [];
  let at = start;
  for (const token of tokens) {
    if (token.start > at) runs.push({ text: text.slice(at, token.start) });
    runs.push({ text: text.slice(token.start, token.end), kind: token.kind });
    at = token.end;
  }
  if (at < end) runs.push({ text: text.slice(at, end) });
  return runs;
}

function diffRuns(text: string): Run[] {
  const kind = /^(?:\+\+\+|---|@@|diff |index )/.test(text)
    ? "comment"
    : { "+": "added", "-": "removed" }[text[0]];
  return [{ text, kind }];
}

/** Its own box on the page, so that only the last one is laid out again while a reply streams in. */
const Chunk = memo(
  function Chunk({ runs }: { runs: Run[] }) {
    return (
      <span className="chat-code-chunk">
        {runs.map(({ text, kind }, i) =>
          kind ? (
            <span key={i} className={"we-" + kind}>
              {text}
            </span>
          ) : (
            text
          ),
        )}
      </span>
    );
  },
  ({ runs: before }, { runs: after }) =>
    before.length === after.length &&
    before.every(({ text, kind }, i) => text === after[i].text && kind === after[i].kind),
);

/** Code in the editor's colors. `path` names a file of the same language. The text stays as it is. */
export function Highlighted({ text, path }: { text: string; path: string }) {
  const chunks = useMemo(() => {
    const starts = lineStarts(text);
    const diff = /\.(?:diff|patch)$/i.test(path);
    // A name of its own keeps the parse of the open document out of the way.
    const { rows } = diff ? { rows: [] } : syntax(text, "\0reply/" + path, starts);
    const chunks: Run[][] = [];
    for (const [i, start] of starts.entries()) {
      if (start === text.length) break;
      const end = starts[i + 1] ?? text.length;
      const runs = diff ? diffRuns(text.slice(start, end)) : runsOf(text, start, end, rows[i] ?? []);
      if (i % chunk) chunks.at(-1)!.push(...runs);
      else chunks.push(runs);
    }
    return chunks;
  }, [text, path]);
  return (
    // The class brings the colors.
    <code className="patch-code">
      {chunks.map((runs, i) => (
        <Chunk key={i} runs={runs} />
      ))}
    </code>
  );
}
