import { useEffect, useState, type ComponentProps } from "react";
import type { Repo, Repository } from "@w-code/protocol";
import type { PullLink } from "@w-code/pulls/model";
import { callIn } from "../app/api";
import { Changes } from ".";
import type { CompareView } from "./Compare";
import { ChangesDiff, type Review } from "./Diff";
import { TurnDiff } from "./TurnDiff";
import { folderName } from "../projects/model";
import { isPath } from "../projects/paths";
import { Select } from "../ui/Select";
import { useWorkspace, WorkspaceContext, type Workspace } from "../app/workspace";

/** The Git state the workbench holds for a folder, and how to read it again. */
export type StateAt = (root: string) => {
  repo: Repo;
  revision: number;
  refresh: () => Promise<void>;
};

const known = new Map<string, Workspace>();
/** The workspace of a repository inside `ws`. One object per root, like the workspaces themselves. */
function workspaceIn(ws: Workspace, { root }: Repository): Workspace {
  const key = JSON.stringify([root, ws.project, ws.name, ws.icon]);
  let workspace = known.get(key);
  if (!workspace) {
    workspace = { ...ws, root, call: (name, ...args) => callIn(root, name, ...args) };
    known.set(key, workspace);
  }
  return workspace;
}
const prefixOf = (repository?: Repository) => (repository?.path ? repository.path + "/" : "");
/** The path of a reviewed file in the workspace. */
export const reviewPath = ({ repository, path }: Review) => path && prefixOf(repository) + path;
/** Whether the user added the repository from elsewhere. The editor only opens the workspace's files. */
const isAway = (repository?: Repository) => !!repository && isPath(repository.path);
const notHere = () => Error("This file is outside the project’s folder, so it cannot be opened here.");
const openPage = (pull: PullLink) => void window.open(pull.url, "_blank", "noopener");

type ChangesProps = Omit<ComponentProps<typeof Changes>, "view" | "setView">;

/** Git Changes of one repository at a time, with a picker when the project holds several. */
export function RepositoryChanges(props: ChangesProps & { revision: number; stateAt: StateAt }) {
  const { thread, visible, review, setReview, stateAt, revision, buffers, error } = props;
  const ws = useWorkspace();
  const [found, setFound] = useState<Repository[]>([]);
  const [chosen, choose] = useState(review?.repository?.root);
  const [view, setView] = useState<CompareView>("uncommitted");
  const usable = found.filter((item) => !item.problem);
  const current = usable.find((item) => item.root === chosen) ?? usable[0];
  const nested = current?.path ? current : undefined;
  const root = nested?.root ?? ws.root;
  const state = stateAt(root);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    ws.call("repositories").then((next) => active && setFound(next), error);
    return () => {
      active = false;
    };
  }, [ws, visible, revision, state.revision]);
  // A turn or a save refreshes the workspace, and may have changed files of this repository.
  useEffect(() => {
    if (nested) void state.refresh();
  }, [revision]);
  const prefix = prefixOf(nested);
  const own = review && (review.repository?.root ?? ws.root) === root ? review : null;
  return (
    <WorkspaceContext.Provider value={nested ? workspaceIn(ws, nested) : ws}>
      {found.length > 1 || nested ? (
        <div className="changes-repository row">
          <Select
            label="Repository"
            className="fill"
            value={root}
            options={usable.map(({ path, root, branch, changes }) => [
              root,
              [
                isPath(path) ? folderName(path) : path || ws.name,
                branch,
                changes && changes + (changes === 1 ? " change" : " changes"),
              ]
                .filter(Boolean)
                .join(" · "),
            ])}
            onChange={(next) => {
              choose(next);
              if (next !== root) setReview(null);
            }}
          />
        </div>
      ) : null}
      <Changes
        key={root}
        {...props}
        {...{ view, setView }}
        repo={state.repo}
        refresh={state.refresh}
        review={own}
        setReview={(next) => setReview(next && { ...next, repository: nested })}
        {...(nested && {
          // The Pull Requests page and a thread's links follow the workspace's own repository.
          thread: { ...thread, pullRequests: undefined },
          linkPull: () => {},
          openPull: openPage,
          changed: (removed: string[]) => props.changed(removed.map((path) => prefix + path)),
          open: (path: string) => (isAway(nested) ? error(notHere()) : props.open(prefix + path)),
          dirty: (path: string) => props.dirty(prefix + path),
          buffers: Object.fromEntries(
            Object.entries(buffers)
              .filter(([path]) => path.startsWith(prefix))
              .map(([path, buffer]) => [path.slice(prefix.length), buffer]),
          ),
        })}
      />
    </WorkspaceContext.Provider>
  );
}

/** The diff of a review, in the repository it was opened from. */
export function RepositoryDiff({
  stateAt,
  open,
  dirty,
  comment,
  thread,
  restored,
  error,
  ...props
}: Omit<ComponentProps<typeof TurnDiff>, "repo" | "revision"> & {
  stateAt: StateAt;
  error: (reason: unknown) => void;
}) {
  const ws = useWorkspace();
  const { repository, turn, step, file } = props.review;
  const prefix = prefixOf(repository);
  const { repo, revision } = stateAt(repository?.root ?? ws.root);
  if (turn !== undefined)
    return (
      <TurnDiff
        key={JSON.stringify([thread, turn, step, file])}
        {...props}
        {...{ repo, revision, open, dirty, comment, thread, restored }}
      />
    );
  return (
    <WorkspaceContext.Provider value={repository ? workspaceIn(ws, repository) : ws}>
      <ChangesDiff
        {...props}
        {...{ repo, revision }}
        open={(path, line) => (isAway(repository) ? error(notHere()) : open(prefix + path, line))}
        dirty={(path) => dirty(prefix + path)}
        comment={comment && ((added) => comment({ ...added, name: prefix + added.name }))}
      />
    </WorkspaceContext.Provider>
  );
}
