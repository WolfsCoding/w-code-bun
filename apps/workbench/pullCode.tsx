import { Fragment, memo, useEffect, useMemo, useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import type { PullDetail, PullFile } from "../../packages/pulls/model";
import { parsePatch, type Line } from "./changes-patch";
import type { Act } from "./pullActions";
import { Changes, Failure } from "./pullControls";
import { addLine, draftKey, usePending } from "./pullDrafts";
import { Composer, PendingLine, ThreadCard } from "./pullReview";
import { usePreferences } from "./settings/context";
import { useWorkspace } from "./workspace";

/** Where a comment on this line goes. Only removed lines are on the left. */
const place = (line: Line) =>
  line.sign === "-"
    ? { side: "left" as const, line: line.old! }
    : { side: "right" as const, line: line.next! };
const tones: Record<string, string> = { "+": " pr-add", "-": " pr-del" };

/** Pending comments name lines of the commit they were written on, so they show only there. */
function useStale(item: PullDetail) {
  const { sha, lines } = usePending(draftKey(item));
  return !!lines.length && sha !== item.sha;
}

const Diff = memo(function Diff({
  path,
  patch,
  item,
  act,
}: {
  path: string;
  patch: string;
  item: PullDetail;
  act: Act;
}) {
  const draft = draftKey(item);
  const [writing, write] = useState("");
  const { rows } = useMemo(() => parsePatch(patch, false), [patch]);
  const threads = item.threads.filter((thread) => thread.path === path);
  const stale = useStale(item);
  const { lines } = usePending(draft);
  const pending = stale ? [] : lines.filter((line) => line.path === path);
  return (
    <div className="pr-diff scroll">
      {rows.map((row, i) => {
        if (!row.left)
          return (
            <div className="pr-code pr-hunk" key={i}>
              {row.hunk}
            </div>
          );
        const at = place(row.left);
        const here = (other: { side: string; line?: number }) =>
          other.side === at.side && other.line === at.line;
        const name = `${path}:${at.side}:${at.line}`;
        return (
          <Fragment key={i}>
            <div className={"pr-code" + (tones[row.left.sign] ?? "")}>
              <span className="pr-number">{row.left.old}</span>
              <span className="pr-number">{row.left.next}</span>
              {item.can.includes("review") && !stale && (
                <button
                  className="pr-add-comment"
                  data-tip="Comment on this line"
                  aria-label={`Comment on ${at.side === "left" ? "removed " : ""}line ${at.line}`}
                  onClick={() => write(name)}
                >
                  <MessageSquarePlus />
                </button>
              )}
              <span>
                {row.left.sign}
                {row.left.text}
              </span>
            </div>
            {threads.filter(here).map((thread) => (
              <ThreadCard key={thread.id} thread={thread} draft={draft} act={act} />
            ))}
            {pending.filter(here).map((line) => (
              <PendingLine key={line.id} line={line} draft={draft} />
            ))}
            {writing === name && !stale && (
              <Composer
                draft={draft}
                name={name}
                label={"Comment on line " + at.line}
                submit="Add to review"
                send={(body) => addLine(draft, item.sha, { path, ...at, body })}
                cancel={() => write("")}
              />
            )}
          </Fragment>
        );
      })}
    </div>
  );
});

export function Files({ item, act }: { item: PullDetail; act: Act }) {
  const ws = useWorkspace();
  const stale = useStale(item);
  const [files, append] = useState<PullFile[]>([]);
  const [page, load] = useState({ number: 1 });
  const [loading, busy] = useState(true);
  const [error, fail] = useState("");
  const [end, done] = useState(false);
  const { diffFiles } = usePreferences();
  useEffect(() => {
    let current = true;
    busy(true);
    fail("");
    ws.call("pullFiles", { repository: item.repository, number: item.number }, page.number)
      .then((rows) => {
        if (!current) return;
        append((prev) => [...prev, ...rows]);
        done(rows.length < 30 || page.number === 100);
      })
      .catch((e) => {
        if (current) fail(e.message);
      })
      .finally(() => {
        if (current) busy(false);
      });
    return () => {
      current = false;
    };
  }, [page, item.repository, item.number]);
  return (
    <div className="pr-files">
      {stale && (
        <p className="pr-pending">
          Your pending comments are on an earlier commit. Submit that review or remove its comments
          before you comment on this one.
        </p>
      )}
      {files.map((file) => (
        <details open={diffFiles === "expanded"} key={file.filename}>
          <summary>
            {file.filename} <Changes item={file} />
          </summary>
          {file.patch ? (
            <Diff path={file.filename} patch={file.patch} item={item} act={act} />
          ) : (
            <small>Patch unavailable. Open {item.service} to view the file.</small>
          )}
        </details>
      ))}
      {loading ? (
        <div className="pr-status">Loading files…</div>
      ) : error ? (
        <Failure message={error} retry={() => load({ ...page })} />
      ) : (
        files.length < item.changedFiles &&
        (end ? (
          <small>Only part of this diff is available. Open {item.service} for all files.</small>
        ) : (
          <button className="pr-more" onClick={() => load({ number: page.number + 1 })}>
            Load More
          </button>
        ))
      )}
    </div>
  );
}
