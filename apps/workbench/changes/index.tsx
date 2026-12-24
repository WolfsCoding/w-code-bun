import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import {
  ArrowUpFromLine,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  GitBranchPlus,
  GitCompare,
  LoaderCircle,
  Maximize,
  Minimize,
  RefreshCw,
} from "lucide-react";
import type { GitAction, GitScope, Info, Repo, Thread } from "../../../packages/protocol";
import type { PublishState } from "../../../packages/protocol/publish";
import type { PullLink } from "../../../packages/pulls/model";
import { useWorkspace } from "../app/workspace";
import type { Review } from "./Diff";
import { allIncluded, changeGroups, included, type ChangedFile, type Included } from "./files";
import { CommitComposer, draftOf, saveDraft } from "./Commit";
import { nextAction, type Plan } from "./next";
import { PublishDialog } from "./PublishDialog";
import { dismissRun, publish, useRun } from "./publishRun";
import { PullDialog } from "./Pull";
import { RunSteps } from "./RunSteps";
import { BranchChanges, CommitHistory, compareViews, type CompareView } from "./Compare";
import { ConfirmDialog } from "../ui/dialogs";
import { ActionMenu } from "../ui/popover";
import "./changes.css";

type Props = {
  thread: Thread;
  FileIcon: ComponentType<{ path: string }>;
  repo: Repo;
  info: Info;
  visible: boolean;
  refresh: () => Promise<void>;
  open: (path: string) => void;
  dirty: (path: string) => boolean;
  buffers: Readonly<Record<string, object>>;
  review: Review | null;
  setReview: (value: Review | null) => void;
  linkPull: (pull: PullLink) => void;
  openPull: (pull: PullLink) => void;
  /** Closes the files that Git removed and reads the new state. */
  changed: (removed: string[]) => Promise<void>;
  error: (error: unknown) => void;
  view: CompareView;
  setView: (view: CompareView) => void;
};
const groups = ["tracked", "unversioned"] as const;
const labels = { tracked: "Changes", unversioned: "Unversioned Files" };

/** Checked files go into the next commit. The choice is kept in Git's index, like staged lines. */
function StageBox({
  label,
  state,
  disabled,
  change,
}: {
  label: string;
  state: Included;
  disabled: boolean;
  change: (on: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      className="wc-check"
      aria-label={label}
      data-tip={state === "partly" ? "Partly staged" : undefined}
      ref={(node) => {
        if (node) node.indeterminate = state === "partly";
      }}
      checked={state === true}
      disabled={disabled}
      onChange={(e) => change(e.target.checked)}
    />
  );
}

export function Changes({
  thread,
  repo,
  visible,
  refresh,
  open,
  dirty,
  buffers,
  review,
  setReview,
  linkPull,
  openPull,
  changed,
  error,
  FileIcon,
  view,
  setView,
}: Props) {
  const ws = useWorkspace();
  const { checkout, branch } = repo;
  const [collapsed, setCollapsed] = useState({ tracked: false, unversioned: false });
  const [busy, setBusy] = useState(false);
  const run = useRun(ws.root);
  const [target, setTarget] = useState<PublishState>();
  const [publishing, showPublish] = useState(false);
  /** A push to the default branch that waits for a yes. */
  const [asking, ask] = useState<Plan | null>(null);
  // Files checked or unchecked here that Git does not know about yet.
  const [picks, setPicks] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [maximized, maximize] = useState(false);
  const [menu, show] = useState<HTMLElement | null>(null);
  const [proposing, propose] = useState(false);
  const shown = useRef(review);
  useLayoutEffect(() => {
    shown.current = review;
  });
  useEffect(() => {
    if (!visible) {
      show(null);
      maximize(false);
      return;
    }
    void refresh();
    const focus = () => {
      void refresh();
    };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [visible]);
  useEffect(() => {
    if (!visible || !checkout) return;
    let current = true;
    ws.call("publishState").then((next) => current && setTarget(next), error);
    return () => {
      current = false;
    };
  }, [visible, repo]);
  const working = busy || !!run?.active;
  const blocked = working || !!checkout?.readOnly;
  const attached = branch !== "(detached)";
  const published = checkout?.upstream === "origin/" + branch;
  const canPush = !blocked && attached && !!checkout?.head && !(published && !checkout.ahead);
  const pull = thread.pullRequests?.find((link) => link.head === branch && link.state === "open");

  async function work(task: () => Promise<unknown>, settle?: (done: boolean) => void) {
    if (blocked) return;
    setBusy(true);
    let done = false;
    try {
      await task();
      done = true;
    } catch (e) {
      error(e);
    }
    await refresh();
    settle?.(done);
    setBusy(false);
  }
  const act = (action: GitAction, settle?: (done: boolean) => void) =>
    work(() => ws.call("gitAction", action), settle);
  function include(files: ChangedFile[], on: boolean) {
    const paths = files.filter((file) => !file.unavailable).map((file) => file.path);
    if (on && paths.some(dirty)) return error("Save unsaved edits before staging these files.");
    setPicks(new Map([...picks, ...paths.map((path) => [path, on] as const)]));
  }
  // Boxes checked while Git is still busy go into the next index update together.
  useEffect(() => {
    if (blocked || !checkout || !picks.size) return;
    const [on] = picks.values();
    const from = on ? "unstaged" : "staged";
    const batch = [...picks.keys()].filter((path) => picks.get(path) === on);
    const paths = batch.filter((path) => checkout[from].some((entry) => entry.path === path));
    const settle = (done: boolean) => {
      setPicks(
        (now) => new Map([...now].filter(([path, pick]) => pick !== on || !batch.includes(path))),
      );
      // The open diff follows its file, which has nothing left to show on the other side.
      const { scope, path } = shown.current ?? {};
      if (done && path && scope === from && paths.includes(path))
        preview(on ? "staged" : "unstaged", path);
    };
    if (paths.length)
      void act({ kind: on ? "stage" : "unstage", paths, revision: checkout.revision }, settle);
    else settle(false);
  }, [picks, blocked]);
  function start(plan: Plan, newBranch = false, sure = false) {
    if (blocked || !checkout) return;
    if (plan.push && !newBranch && !sure && branch === target?.main) return ask(plan);
    const { message, options } = draftOf(ws.root, branch);
    void publish(ws, plan, {
      ...{ thread, branch, checkout, message, options, newBranch, dirty, refresh },
      keep: (at, message) => saveDraft(ws.root, at, { message }),
      committed: (at) => saveDraft(ws.root, at, { message: "", options: { ...options, author: "" } }),
      link: linkPull,
    });
  }
  function update() {
    if (Object.keys(buffers).some(dirty)) return error("Save your unsaved files first.");
    void work(async () => changed(await ws.call("branchAction", { kind: "update" })));
  }
  function preview(scope: GitScope, path?: string) {
    show(null);
    maximize(false);
    const buffer =
      scope === "unstaged" && path && Object.hasOwn(buffers, path) ? buffers[path] : undefined;
    setReview({ scope, path, buffer, refresh, error });
  }
  const stateOf = (file: ChangedFile) => picks.get(file.path) ?? included(file);
  function renderFile(file: ChangedFile) {
    const { path, status, from, unavailable, deleted, staged, unstaged } = file;
    const split = path.lastIndexOf("/");
    return (
      <div
        key={path}
        className={"changes-row changes-file row" + (review?.path === path ? " selected" : "")}
        data-status={status}
      >
        <StageBox
          label={"Stage " + path}
          state={stateOf(file)}
          disabled={!!unavailable || !!checkout?.readOnly}
          change={(on) => include([file], on)}
        />
        <button
          className="fill"
          data-tip={unavailable || (from ? from + " → " + path : path)}
          aria-label={"Show Changes " + path}
          onClick={() => preview(unstaged ? "unstaged" : "staged", path)}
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
        {staged && unstaged && (
          <button
            className="changes-part"
            data-tip="Show Staged Part"
            aria-label={"Show Staged Part " + path}
            onClick={() => preview("staged", path)}
          >
            <GitCompare />
          </button>
        )}
      </div>
    );
  }
  function renderGroup(group: (typeof groups)[number], files: ChangedFile[]) {
    if (!files.length) return null;
    const label = labels[group];
    const usable = files.filter((file) => !file.unavailable);
    const fold = () => setCollapsed({ ...collapsed, [group]: !collapsed[group] });
    return (
      <section key={group} aria-label={label}>
        <div className="changes-row changes-group row">
          <button aria-label={"Toggle " + label} aria-expanded={!collapsed[group]} onClick={fold}>
            {collapsed[group] ? <ChevronRight /> : <ChevronDown />}
          </button>
          <StageBox
            label={"Stage all " + label}
            state={allIncluded(usable.map(stateOf))}
            disabled={!usable.length || !!checkout?.readOnly}
            change={(on) => include(usable, on)}
          />
          <button className="fill" tabIndex={-1} onClick={fold}>
            {label}
            <span className="changes-count">
              {files.length} {files.length === 1 ? "file" : "files"}
            </span>
          </button>
        </div>
        {!collapsed[group] && files.map(renderFile)}
      </section>
    );
  }
  const changes = checkout && changeGroups(checkout);
  const compared = { repo, visible, review, setReview, FileIcon, open, refresh, error };
  return (
    <div
      className={"changes fill" + (maximized ? " maximized" : "")}
      aria-busy={working || !!picks.size}
      onKeyDown={(e) => {
        if (e.key === "Escape") maximize(false);
      }}
    >
      <div className="panel-title row">
        Git Changes
        <span className="fill" />
        {checkout && (
          <button
            data-tip={published || !attached ? "Push Branch" : "Publish Branch"}
            aria-label="Push Branch"
            disabled={!canPush}
            onClick={() => start({ push: true })}
          >
            {run?.steps.some((step) => step.id === "push" && step.state === "running") ? (
              <LoaderCircle className="spin" />
            ) : (
              <ArrowUpFromLine />
            )}
          </button>
        )}
        <button data-tip aria-label="Refresh" disabled={working} onClick={() => void refresh()}>
          <RefreshCw />
        </button>
        {checkout && (
          <button
            data-tip
            aria-label="Git Actions"
            aria-haspopup="menu"
            aria-expanded={!!menu}
            onClick={(e) => show(menu ? null : e.currentTarget)}
          >
            <Ellipsis />
          </button>
        )}
        <button
          data-tip
          aria-label={maximized ? "Restore Panel" : "Maximize Panel"}
          onClick={() => maximize(!maximized)}
        >
          {maximized ? <Minimize /> : <Maximize />}
        </button>
      </div>
      {!checkout || !changes ? (
        <div className="changes-init">
          <p className="muted">This folder is not a Git repository.</p>
          <button disabled={working} onClick={() => void work(() => ws.call("initGit"))}>
            <GitBranchPlus />
            Initialize Git
          </button>
        </div>
      ) : (
        <>
          <div className="compare-views row" role="group" aria-label="Compare">
            {compareViews.map(([key, label]) => (
              <button key={key} aria-pressed={view === key} onClick={() => setView(key)}>
                {label}
              </button>
            ))}
          </div>
          <BranchChanges {...compared} hidden={view !== "branch"} />
          <CommitHistory {...compared} hidden={view !== "commits"} />
          <div className="changes-list scroll fill" hidden={view !== "uncommitted"}>
            {checkout.readOnly && <p className="muted">{checkout.readOnly}</p>}
            {!repo.changes.length && (
              <p className="muted">{checkout.head ? "No changes." : "No commits yet."}</p>
            )}
            {groups.map((group) => renderGroup(group, changes[group]))}
          </div>
          {run && <RunSteps run={run} form={() => propose(true)} close={() => dismissRun(ws.root)} />}
          <div hidden={view !== "uncommitted"}>
            <CommitComposer
              {...{ thread, branch, checkout, target, start, update, pull, error }}
              next={target && nextAction({ branch, checkout }, target, !!pull)}
              publish={() => showPublish(true)}
              visible={visible && view === "uncommitted"}
              busy={working}
              review={() => preview("staged")}
              openPull={() => (pull ? openPull(pull) : propose(true))}
            />
          </div>
          {menu && (
            <ActionMenu
              label="Git Actions"
              anchor={menu}
              align="end"
              onClose={() => show(null)}
              items={[
                {
                  label: "Review Staged Changes",
                  icon: <GitCompare />,
                  disabled: !checkout.staged.length,
                  action: () => preview("staged"),
                },
                {
                  label: "Review Unstaged Changes",
                  icon: <GitCompare />,
                  disabled: !checkout.unstaged.length,
                  action: () => preview("unstaged"),
                },
              ]}
            />
          )}
          {asking && (
            <ConfirmDialog
              close={() => ask(null)}
              dialog={{
                title: `${asking.commit ? "Commit & push" : "Push"} to ${branch}?`,
                description: asking.commit
                  ? `${branch} is the default branch. You can go on, or commit to a new branch and push that one.`
                  : `${branch} is the default branch.`,
                initialFocus: "confirm",
                ...(asking.commit
                  ? {
                      confirmLabel: "Use a new branch",
                      onConfirm: () => start(asking, true),
                      secondary: [`Commit & push to ${branch}`, () => start(asking, false, true)],
                    }
                  : {
                      confirmLabel: `Push to ${branch}`,
                      onConfirm: () => start(asking, false, true),
                    }),
              }}
            />
          )}
          {publishing && (
            <PublishDialog branch={branch} refresh={refresh} close={() => showPublish(false)} />
          )}
          {proposing && (
            <PullDialog
              thread={thread}
              uncommitted={repo.changes.length}
              link={linkPull}
              open={openPull}
              refresh={refresh}
              close={() => propose(false)}
            />
          )}
        </>
      )}
    </div>
  );
}
