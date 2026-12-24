import { useEffect, useRef, useState } from "react";
import type { PreferencePatch } from "../../../packages/preferences";
import type { GitEntry } from "../../../packages/protocol";
import {
  pullRef,
  type PullCommit,
  type PullDetail,
  type PullFile,
  type ViewedFiles,
} from "../../../packages/pulls/model";
import { FilePatch } from "../changes/Diff";
import { useDiffFiles } from "../changes/useDiffFiles";
import { useDiffLayout } from "../changes/useDiffLayout";
import type { Act } from "./Actions";
import { Changes, Failure } from "./Controls";
import { useRemarks, useStale } from "./Remarks";
import { reason, Refused } from "./Review";
import { usePreferences } from "../settings/context";
import { useWorkspace } from "../app/workspace";
import { Select } from "../ui/Select";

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
  /** Resolves to whether the service took it. */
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
      return true;
    } catch (e) {
      set(before);
      refuse(reason(e));
      return false;
    } finally {
      writes.current++;
    }
  }
  return { viewed, mark, refused };
}

/** The commits of the pull request, the newest first. */
function useCommits(item: PullDetail) {
  const ws = useWorkspace();
  const [commits, setCommits] = useState<PullCommit[]>([]);
  const [refused, refuse] = useState("");
  useEffect(() => {
    let current = true;
    ws.call("pullCommits", pullRef(item))
      .then((found) => {
        if (current) setCommits(found.toReversed());
      })
      .catch((e) => {
        if (current) refuse("The commits could not be read. " + reason(e));
      });
    return () => {
      current = false;
    };
  }, [ws, item.host, item.repository, item.number, item.sha]);
  return { commits, refused };
}

type Entry = GitEntry & { file: PullFile };
/** The services tell apart what happened to a file in different ways. The patch says it for all. */
function statusOf({ from, patch = "" }: PullFile) {
  if (from) return "R";
  if (/^@@ -0,0 /m.test(patch)) return "A";
  if (/^@@ -\d+(?:,\d+)? \+0,0 @@/m.test(patch)) return "D";
  return patch && "M";
}
const entryOf = (file: PullFile, service: string): Entry => ({
  path: file.filename,
  from: file.from,
  status: statusOf(file),
  unavailable: file.patch ? undefined : `Patch unavailable. Open ${service} to view the file.`,
  file,
});

const all = "all";
type Props = {
  item: PullDetail;
  act: Act;
  /** Loads up to this file and scrolls to it. */
  target?: string;
  save: (patch: PreferencePatch) => void;
};
export function Files({ item, act, target, save }: Props) {
  const ws = useWorkspace();
  const wanted = useRef(target);
  const stale = useStale(item);
  const { commits, refused: noCommits } = useCommits(item);
  const [files, append] = useState<Entry[]>([]);
  const [page, load] = useState({ number: 1, commit: "" });
  const [loading, busy] = useState(true);
  const [error, fail] = useState("");
  const [end, done] = useState(false);
  const preferences = usePreferences();
  const { commit } = page;
  useEffect(() => {
    let current = true;
    busy(true);
    fail("");
    ws.call("pullFiles", pullRef(item), page.number, ...(commit ? [commit] : []))
      .then((rows) => {
        if (!current) return;
        const found = rows.map((file) => entryOf(file, item.service));
        append((prev) => (page.number === 1 ? found : [...prev, ...found]));
        const last = rows.length < 30 || page.number === 100;
        done(last);
        if (wanted.current && !last && !rows.some((file) => file.filename === wanted.current))
          load({ ...page, number: page.number + 1 });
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
  const { viewed: marks, mark, refused } = useViewed(item);
  // The marks and the comments are about the whole change.
  const viewed = commit ? undefined : marks;
  const count = Object.values(viewed ?? {}).filter((state) => state === "viewed").length;
  const remarksOn = useRemarks(item, act);
  const list = useRef<HTMLDivElement>(null);
  const layout = useDiffLayout(list, preferences, save);
  const { split, wrapOriginal, wrapModified } = layout;
  const shape = useDiffFiles(
    list,
    files,
    (path) => path !== target && (preferences.diffFiles === "collapsed" || viewed?.[path] === "viewed"),
    preferences,
    save,
    target,
  );
  useEffect(() => {
    if (!wanted.current || !files.some((entry) => entry.path === wanted.current)) return;
    shape.reveal(wanted.current);
    wanted.current = undefined;
  }, [files]);
  function pick(value: string) {
    append([]);
    done(false);
    load({ number: 1, commit: value === all ? "" : value });
  }
  async function view(path: string, on: boolean) {
    shape.fold(path, on);
    if (!(await mark(path, on))) shape.fold(path, !on);
  }
  const whitespace = {
    show: !preferences.hideWhitespace,
    raw: false,
    setShow: (show: boolean) => save({ hideWhitespace: !show }),
    setRaw: () => {},
  };
  return (
    <div className="pr-files">
      <div className="row patch-title">
        {commits.length > 1 && (
          <Select
            label="Commits to show"
            value={commit || all}
            options={[
              [all, "All commits"],
              ...commits.map(({ sha, title }) => [sha, title, <code>{sha.slice(0, 7)}</code>] as const),
            ]}
            onChange={pick}
          />
        )}
        <span className="clip fill muted">
          {viewed &&
            `${count} of ${item.changedFiles} ${item.changedFiles === 1 ? "file" : "files"} viewed`}
        </span>
        {layout.tools}
        {shape.tools}
      </div>
      <Refused>{refused || noCommits}</Refused>
      {commit
        ? item.can.includes("review") && (
            <p>Comments are written on the whole change. Switch to All commits to read or write one.</p>
          )
        : stale && (
            <p className="pr-pending">
              Your pending comments are on an earlier commit. Submit that review or remove its comments
              before you comment on this one.
            </p>
          )}
      <div className="diff-body">
        <div className="diff-list" ref={list}>
          {shape.onlyTests}
          {shape.shown.map((entry) => (
            <FilePatch
              key={commit + entry.path}
              entry={entry}
              given={entry.file.patch}
              {...{ split, wrapOriginal, wrapModified, whitespace }}
              collapsed={shape.folded(entry.path)}
              collapse={(value) => shape.fold(entry.path, value)}
              {...(commit ? undefined : remarksOn(entry.path, entry.file.patch))}
              aside={
                <>
                  {entry.unavailable && <Changes item={entry.file} />}
                  {viewed && (
                    <label
                      data-tip={
                        viewed[entry.path] === "changed"
                          ? "It changed since you marked it as viewed."
                          : undefined
                      }
                    >
                      <input
                        type="checkbox"
                        aria-label={"Viewed " + entry.path}
                        checked={viewed[entry.path] === "viewed"}
                        onChange={(e) => view(entry.path, e.target.checked)}
                      />
                      {viewed[entry.path] === "changed" ? "Changed" : "Viewed"}
                    </label>
                  )}
                </>
              }
            />
          ))}
          {loading ? (
            <div className="pr-status">Loading files…</div>
          ) : error ? (
            <Failure message={error} retry={() => load({ ...page })} />
          ) : !end ? (
            <button className="pr-more" onClick={() => load({ ...page, number: page.number + 1 })}>
              Load More
            </button>
          ) : (
            !commit &&
            files.length < item.changedFiles && (
              <p>Only part of this diff is available. Open {item.service} for all files.</p>
            )
          )}
        </div>
        {shape.tree}
      </div>
    </div>
  );
}
