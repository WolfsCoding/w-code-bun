import { useMemo, useState } from "react";
import type { PullDetail } from "../../../packages/pulls/model";
import type { GitEntry } from "../../../packages/protocol";
import type { LineComment } from "../changes/comments";
import { FilePatch, type DiffNote } from "../changes/Diff";
import type { Act } from "./Actions";
import { addLine, draftKey, usePending } from "./drafts";
import { useHandoff } from "./Handoff";
import { anchorAt, lineNumbers, placeLines } from "./lines";
import { Composer, PendingLine, Refused, ThreadCard } from "./Review";

/** Pending comments name lines of the commit they were written on, so they show only there. */
export function useStale(item: PullDetail) {
  const { sha, lines } = usePending(draftKey(item));
  return !!lines.length && sha !== item.sha;
}

/** What `FilePatch` needs to show and write the comments of a pull request on its lines. */
export function useRemarks(item: PullDetail, act: Act) {
  const key = draftKey(item);
  const stale = useStale(item);
  const { lines } = usePending(key);
  const [draft, write] = useState<LineComment>();
  const handoff = useHandoff();
  const writable = item.can.includes("review") && !stale;
  return (path: string, patch = "") => {
    const notes: DiffNote[] = [];
    for (const thread of item.threads)
      if (thread.path === path && thread.line)
        notes.push({
          id: thread.id,
          at: anchorAt({ line: thread.line, side: thread.side }),
          view: <ThreadCard thread={thread} draft={key} act={act} />,
        });
    for (const line of stale ? [] : lines)
      if (line.path === path)
        notes.push({
          id: line.id,
          at: anchorAt(line),
          view: <PendingLine line={line} draft={key} />,
        });
    if (!writable) return { notes };
    const compose = (comment: LineComment) => {
      const { start, end } = comment;
      const place = placeLines(patch, start, end);
      const refused = typeof place === "string" ? place : "";
      const label =
        typeof place === "string"
          ? "these lines"
          : (place.start ? "lines " : "line ") + lineNumbers(place);
      return (
        <Composer
          draft={key}
          name={"line:" + path}
          label={"Comment on " + label}
          hint={
            refused ? (
              <Refused>{refused}</Refused>
            ) : (
              <small>Shift+click a line number to include more lines</small>
            )
          }
          submit="Add to review"
          send={(body) => {
            if (typeof place === "string") throw Error(place);
            addLine(key, item.sha, { path, ...place, body });
          }}
          also={
            handoff && {
              label: "Add to chat",
              run: (text) => handoff.lines({ ...comment, text }),
            }
          }
          cancel={() => write(undefined)}
        />
      );
    };
    return { notes, draft, write, compose };
  };
}

/** A few lines of a file, with their conversations. */
export function Excerpt(props: { path: string; patch: string; item: PullDetail; act: Act }) {
  const { path, patch, item, act } = props;
  const remarks = useRemarks(item, act);
  const entry = useMemo((): GitEntry => ({ path, status: "M" }), [path]);
  return (
    <FilePatch
      bare
      entry={entry}
      given={patch}
      split={false}
      wrapOriginal
      wrapModified
      {...remarks(path, patch)}
    />
  );
}
