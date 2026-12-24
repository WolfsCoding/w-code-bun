import { useEffect, useRef, useState, type ComponentType } from "react";
import { ChevronDown, ChevronRight, GitCompare } from "lucide-react";
import type { BranchComparison, Commit, GitEntry, GitRange, Repo } from "../../../packages/protocol";
import type { Review } from "./Diff";
import { age } from "../app/state";
import { Select } from "../ui/Select";
import { useWorkspace } from "../app/workspace";

export const compareViews = [
  ["uncommitted", "Uncommitted"],
  ["branch", "Changes"],
  ["commits", "Commits"],
] as const;
export type CompareView = (typeof compareViews)[number][0];

type Props = {
  repo: Repo;
  visible: boolean;
  hidden: boolean;
  review: Review | null;
  setReview: (review: Review | null) => void;
  FileIcon: ComponentType<{ path: string }>;
  open: (path: string) => void;
  refresh: () => Promise<void>;
  error: (error: unknown) => void;
};
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const shortRef = (ref: string) => ref.replace(/^refs\/(heads|remotes|tags)\//, "");
const sameRange = (a?: GitRange, b?: GitRange) => !!a && a.base === b?.base && a.head === b.head;

function Files({
  files,
  range,
  title,
  ...props
}: Omit<Props, "repo" | "visible" | "hidden"> & { files: GitEntry[]; range: GitRange; title: string }) {
  const { review, setReview, FileIcon, open, refresh, error } = props;
  return files.map(({ path, from, status, unavailable, deleted }) => {
    const split = path.lastIndexOf("/");
    const selected = review?.path === path && sameRange(review.range, range);
    return (
      <div
        key={path}
        className={"changes-row changes-file row compare-file" + (selected ? " selected" : "")}
        data-status={status}
      >
        <button
          className="fill"
          data-tip={unavailable || (from ? from + " → " + path : path)}
          aria-label={"Show Changes " + path}
          onClick={() =>
            setReview({ scope: "unstaged", range: { ...range, title, files }, path, refresh, error })
          }
          onDoubleClick={() => {
            if (!deleted && !unavailable) open(path);
          }}
        >
          <FileIcon path={path} />
          <span className="clip changes-name">{path.slice(split + 1)}</span>
          <span className="fill" />
          <span className="clip changes-path">
            <bdi>{path.slice(0, Math.max(0, split))}</bdi>
          </span>
        </button>
      </div>
    );
  });
}

/** What the checkout adds to another branch, uncommitted changes included. */
export function BranchChanges(props: Props) {
  const { repo, hidden, review, setReview, refresh, error } = props;
  const ws = useWorkspace();
  const visible = props.visible && !hidden;
  const [chosen, choose] = useState<string>();
  const [refs, setRefs] = useState<string[]>([]);
  const [found, setFound] = useState<BranchComparison>();
  const [problem, setProblem] = useState("");
  const shown = useRef(review);
  shown.current = review;
  const revision = repo.checkout?.revision;
  useEffect(() => {
    if (!visible) return;
    let active = true;
    ws.call("branches").then(({ local, remote, tags }) => {
      if (active)
        setRefs([
          ...local.map(({ name }) => "refs/heads/" + name),
          ...remote.map((name) => "refs/remotes/" + name),
          ...tags.map((name) => "refs/tags/" + name),
        ]);
    }, error);
    ws.call("compareBranch", chosen).then(
      (next) => {
        if (!active) return;
        setFound(next);
        setProblem("");
        // The open diff follows the files on disk, like the list.
        const open = shown.current;
        if (next.ref && next.range && open?.range && !open.range.head)
          setReview({
            ...open,
            range: { ...next.range, title: "Against " + shortRef(next.ref), files: next.files },
          });
      },
      (e) => {
        if (active) setProblem(message(e));
      },
    );
    return () => {
      active = false;
    };
  }, [visible, chosen, revision]);
  const ref = chosen ?? found?.ref;
  const { range, files = [] } = found ?? {};
  const title = ref ? "Against " + shortRef(ref) : "";
  return (
    <div className="changes-list scroll fill" hidden={hidden} aria-label="Branch changes" role="region">
      <div className="row compare-base">
        <span>Against</span>
        <Select
          label="Compare with"
          value={ref ?? ""}
          options={(ref && !refs.includes(ref) ? [ref, ...refs] : refs).map((item) => [
            item,
            shortRef(item),
          ])}
          onChange={choose}
          className="fill"
        />
        <button
          data-tip
          aria-label="Review All Changes"
          disabled={!files.length || !!problem}
          onClick={() =>
            range && setReview({ scope: "unstaged", range: { ...range, title, files }, refresh, error })
          }
        >
          <GitCompare />
        </button>
      </div>
      {problem ? (
        <p className="muted">{problem}</p>
      ) : !found ? (
        <p className="muted">Comparing…</p>
      ) : !range ? (
        <p className="muted">Choose a branch to compare with.</p>
      ) : files.length ? (
        <Files {...props} {...{ files, range, title }} />
      ) : (
        <p className="muted">Nothing differs from this branch.</p>
      )}
    </div>
  );
}

/** The latest commits of the checkout, each with the files it changed. */
export function CommitHistory(props: Props) {
  const { repo, hidden, review, setReview, refresh, error } = props;
  const ws = useWorkspace();
  const visible = props.visible && !hidden;
  const [commits, setCommits] = useState<Commit[]>();
  const [details, setDetails] = useState<Record<string, { range: GitRange; files: GitEntry[] }>>({});
  const [unfolded, unfold] = useState<string>();
  const head = repo.checkout?.head;
  useEffect(() => {
    if (!visible) return;
    let active = true;
    ws.call("commits").then((next) => active && setCommits(next), error);
    return () => {
      active = false;
    };
  }, [visible, head]);
  async function toggle({ id, short, subject }: Commit) {
    if (unfolded === id) return unfold(undefined);
    unfold(id);
    try {
      const found = details[id] ?? (await ws.call("commitFiles", id));
      setDetails((old) => ({ ...old, [id]: found }));
      const title = short + " " + subject;
      setReview({
        scope: "unstaged",
        range: { ...found.range, title, files: found.files },
        refresh,
        error,
      });
    } catch (e) {
      error(e);
    }
  }
  return (
    <div className="changes-list scroll fill" hidden={hidden} aria-label="Commits" role="region">
      {commits && !commits.length && <p className="muted">No commits yet.</p>}
      {commits?.map((commit) => {
        const { id, short, subject, author, time } = commit;
        const open = unfolded === id;
        const detail = details[id];
        return (
          <section key={id}>
            <button
              className={
                "compare-commit row" + (review?.range?.head === id && !review.path ? " selected" : "")
              }
              aria-expanded={open}
              onClick={() => void toggle(commit)}
            >
              {open ? <ChevronDown /> : <ChevronRight />}
              <span className="fill">
                <span className="clip">{subject || "(no message)"}</span>
                <small className="clip">
                  {short} · {author} · <time dateTime={new Date(time).toISOString()}>{age(time)}</time>
                </small>
              </span>
            </button>
            {open &&
              detail &&
              (detail.files.length ? (
                <Files {...props} {...detail} title={short + " " + subject} />
              ) : (
                <p className="muted">This commit changes no files here.</p>
              ))}
          </section>
        );
      })}
    </div>
  );
}
