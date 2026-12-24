import { Fragment, memo, useEffect, useMemo, useRef, useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import {
  pullRef,
  type PullDetail,
  type PullFile,
  type ViewedFiles,
} from "../../../packages/pulls/model";
import { commentRange } from "../changes/comments";
import { parsePatch, type Line } from "../changes/patch";
import type { Act } from "./Actions";
import { Changes, Failure } from "./Controls";
import { addLine, draftKey, usePending } from "./drafts";
import { useHandoff } from "./Handoff";
import { Composer, PendingLine, reason, Refused, ThreadCard } from "./Review";
import { usePreferences } from "../settings/context";
import { useWorkspace } from "../app/workspace";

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

export const Diff = memo(function Diff({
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
  const handoff = useHandoff();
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
                also={
                  handoff && {
                    label: "Add to chat",
                    run(text) {
                      const anchor = {
                        side: at.side === "left" ? "old" : "new",
                        line: at.line,
                      } as const;
                      const range = commentRange(rows, anchor, anchor, false);
                      if (range) handoff.lines({ path, ...range, text });
                    },
                  }
                }
                cancel={() => write("")}
              />
            )}
          </Fragment>
        );
      })}
    </div>
  );
});

/** The marks live on the service, so they are read again with every refresh. */
function useViewed(item: PullDetail) {
  const ws = useWorkspace();
  const { repository, number, sha } = item;
  const [viewed, setViewed] = useState<ViewedFiles>();
  const [refused, refuse] = useState("");
  // Counts the starts and ends of writes. A read that overlaps one is older than what is shown.
  const writes = useRef(0);
  useEffect(() => {
    if (!item.can.includes("viewed")) return;
    let current = true;
    const started = writes.current;
    ws.call("pullViewed", { repository, number })
      .then((marked) => {
        if (current && writes.current === started) setViewed(marked);
      })
      .catch((e) => {
        if (current) refuse("The viewed files could not be read. " + reason(e));
      });
    return () => {
      current = false;
    };
  }, [ws, item]);
  async function mark(path: string, on: boolean) {
    const before = viewed?.[path];
    const set = (state?: ViewedFiles[string]) =>
      setViewed((prev) => {
        const { [path]: _, ...others } = prev ?? {};
        return state ? { ...others, [path]: state } : others;
      });
    const after = on ? "viewed" : undefined;
    refuse("");
    writes.current++;
    set(after);
    try {
      await ws.call("pullAction", { repository, number }, { kind: "viewed", path, viewed: on, sha });
      set(after);
    } catch (e) {
      set(before);
      refuse(reason(e));
    } finally {
      writes.current++;
    }
  }
  return { viewed, mark, refused };
}

const reveal = (file: HTMLElement | null) => file?.scrollIntoView();

/** With a `target`, loads up to that file and scrolls to it. */
export function Files({ item, act, target }: { item: PullDetail; act: Act; target?: string }) {
  const ws = useWorkspace();
  const wanted = useRef(target);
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
    ws.call("pullFiles", pullRef(item), page.number)
      .then((rows) => {
        if (!current) return;
        append((prev) => [...prev, ...rows]);
        const last = rows.length < 30 || page.number === 100;
        done(last);
        if (rows.some((file) => file.filename === wanted.current)) wanted.current = undefined;
        if (wanted.current && !last) load({ number: page.number + 1 });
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
  const { viewed, mark, refused } = useViewed(item);
  const count = Object.values(viewed ?? {}).filter((state) => state === "viewed").length;
  return (
    <div className="pr-files">
      {viewed && (
        <p>
          {count} of {item.changedFiles} {item.changedFiles === 1 ? "file" : "files"} viewed
        </p>
      )}
      <Refused>{refused}</Refused>
      {stale && (
        <p className="pr-pending">
          Your pending comments are on an earlier commit. Submit that review or remove its comments
          before you comment on this one.
        </p>
      )}
      {files.map((file) => (
        <details
          open={
            file.filename === target ||
            (diffFiles === "expanded" && viewed?.[file.filename] !== "viewed")
          }
          key={file.filename}
          ref={file.filename === target ? reveal : undefined}
        >
          <summary>
            {file.filename} <Changes item={file} />
            {viewed && (
              <label
                data-tip={
                  viewed[file.filename] === "changed"
                    ? "It changed since you marked it as viewed."
                    : undefined
                }
              >
                <input
                  type="checkbox"
                  aria-label={"Viewed " + file.filename}
                  checked={viewed[file.filename] === "viewed"}
                  onChange={(e) => mark(file.filename, e.target.checked)}
                />
                {viewed[file.filename] === "changed" ? "Changed" : "Viewed"}
              </label>
            )}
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
