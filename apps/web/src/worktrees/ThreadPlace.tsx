// Follows T3 Code's BranchToolbar, BranchToolbarEnvModeSelector and BranchToolbarBranchSelector.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Folder, FolderGit2, GitBranch } from "@w-code/icons";
import type { Thread } from "@w-code/contracts";
import type { WorktreeStart } from "@w-code/contracts/worktree";
import { ariaKey, commandOf } from "@w-code/preferences/keys";
import { useWorkspace } from "../app/workspace";
import type { BranchTools } from "../navigation/BranchPicker";
import { usePreferences } from "../settings/context";
import { Switch } from "../ui/Switch";
import { ActionMenu, type MenuItem } from "../ui/popover";
import { RefPicker } from "./RefPicker";
import { RepositoryPicker } from "./RepositoryPicker";
import type { RefChoice } from "./refs";
import {
  canMove,
  isRemoteBase,
  moveTo,
  pickedBase,
  pickedRepositories,
  previousWorktree,
  startsFromRemote,
  startsInWorktree,
} from "./start";
import "./worktrees.css";

const nameOf = (path: string) => path.split(/[\\/]/).pop()!;
type Menu = "place" | "base" | "branch";

/** Where a thread works. Until its first message is sent, the user can pick another place. */
export function ThreadPlace({
  thread,
  threads,
  home,
  branch,
  head,
  several,
  busy,
  tools,
  links,
  patch,
}: {
  thread: Thread;
  threads: Thread[];
  /** The project's own folder. */
  home?: string;
  /** What the thread's folder has checked out. Empty without Git. */
  branch: string;
  /** The same where a worktree can be made: empty when not known yet, absent without worktrees. */
  head?: string;
  /** Each model gets a worktree of its own. */
  several: boolean;
  busy: boolean;
  /** Absent where the branch cannot be changed. */
  tools?: Pick<BranchTools, "unsaved" | "changed" | "checkoutPull">;
  /** The thread's pull request and issue. */
  links?: ReactNode;
  patch: (change: Partial<Thread>) => void;
}) {
  const ws = useWorkspace();
  const preferences = usePreferences();
  const movable = head !== undefined && canMove(thread);
  const [read, setRead] = useState<{ ws: typeof ws; start: WorktreeStart | null }>();
  // Another folder has another branch to start from.
  const start = read?.ws === ws ? read.start : null;
  const [menu, open] = useState<{ kind: Menu; anchor: HTMLElement }>();
  const opened = menu?.kind;
  const chosen = startsInWorktree(thread, preferences);
  // Reading the branches takes several Git processes, so an ordinary new thread goes without.
  const needed = movable && (several || chosen || !head || !!opened);
  useEffect(() => {
    if (!needed) return;
    let stale = false;
    ws.call("worktreeStart").then(
      (start) => !stale && setRead({ ws, start }),
      () => !stale && setRead({ ws, start: null }),
    );
    return () => {
      stale = true;
    };
  }, [ws, head, needed, opened]);
  const ref = chosen && !several && !busy ? (pickedBase(thread) ?? start?.base) : undefined;
  const fromRemote = startsFromRemote(thread, preferences);
  const { id, draft } = thread;
  const opening = useRef({ id, draft });
  const asked = useRef({ at: 0, ref: "", fromRemote, ws });
  useEffect(() => {
    // A draft that is only looked at makes none.
    if (opening.current.id !== id) opening.current = { id, draft };
    if (!movable || !start || !ref || !draft.trim() || draft === opening.current.draft) return;
    const last = asked.current;
    const same = last.ws === ws && last.ref === ref && last.fromRemote === fromRemote;
    // The host keeps it for five minutes after the last time it is asked.
    if (same && Date.now() - last.at < 60_000) return;
    asked.current = { at: Date.now(), ref, fromRemote, ws };
    ws.call("prepareWorktree", ref, fromRemote).catch(() => {});
  }, [ws, movable, start, ref, fromRemote, id, draft]);

  const placeButton = useRef<HTMLButtonElement>(null);
  const branchButton = useRef<HTMLButtonElement>(null);
  const previous = start && previousWorktree(thread, threads, start);
  const move = (worktree?: string) =>
    patch({ ...moveTo(thread, worktree), start: { kind: "checkout" } });
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.defaultPrevented) return;
      const command = commandOf(e);
      if (command === "chooseWorkspace" || command === "chooseBranch") {
        e.preventDefault();
        (command === "chooseBranch" ? branchButton : placeButton).current?.click();
      } else if (command === "previousWorktree" && movable && !busy) {
        e.preventDefault();
        void ws.call("worktreeStart").then((start) => {
          const found = start && previousWorktree(thread, threads, start);
          if (found) move(found.path);
        });
      }
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });

  const toggle = (kind: Menu, anchor: HTMLElement) =>
    open(opened === kind ? undefined : { kind, anchor });
  const close = () => open(undefined);
  const name = thread.worktree ? nameOf(thread.worktree) : "Current checkout";
  const choosable = movable && !!(start || head);
  const fresh = choosable && (several || chosen);
  const label = fresh ? "New worktree" : name;
  const base = pickedBase(thread) ?? start?.base ?? head ?? "";
  const picks = thread.start?.kind === "worktree" ? thread.start : undefined;
  const shownBranch = branch === "(detached)" ? "Detached HEAD" : branch;

  async function checkout({ name, ref, elsewhere }: RefChoice) {
    if (name === branch) return;
    if (elsewhere && movable) {
      const { root } = await ws.call("openWorktree", { kind: "open", path: elsewhere });
      return move(root === home ? undefined : root);
    }
    await change({ kind: "checkout", ref });
  }
  async function change(action: { kind: "checkout"; ref: string } | { kind: "create"; name: string }) {
    if (tools!.unsaved && action.kind === "checkout") throw Error("Save your unsaved files first.");
    await tools!.changed(await ws.call("branchAction", action));
  }
  const items: MenuItem[] = [
    ...(thread.worktree ? [{ label: "Current worktree", hint: head || name, checked: true }] : []),
    {
      label: "Current checkout",
      checked: !fresh && !thread.worktree,
      action: () => move(),
    },
    {
      label: "New worktree",
      checked: fresh,
      action: () => patch({ ...moveTo(thread), start: { kind: "worktree" } }),
    },
    ...(previous
      ? [
          {
            label: "Previous worktree",
            hint: previous.branch || nameOf(previous.path),
            checked: false,
            action: () => move(previous.path),
          },
        ]
      : []),
  ];
  return (
    <>
      {choosable ? (
        <button
          ref={placeButton}
          className="wt-place wt-workspace"
          aria-label={"Workspace: " + label}
          data-tip={
            several
              ? "Each model starts in its own worktree."
              : fresh || !thread.worktree
                ? "Workspace"
                : thread.worktree
          }
          aria-keyshortcuts={ariaKey("chooseWorkspace")}
          aria-haspopup="menu"
          aria-expanded={opened === "place"}
          disabled={busy || several}
          onClick={(e) => toggle("place", e.currentTarget)}
        >
          {fresh || thread.worktree ? <FolderGit2 /> : <Folder />}
          <span className="clip">{label}</span>
          {!several && <ChevronDown />}
        </button>
      ) : (
        <span className="row chat-local" data-tip={ws.root}>
          {thread.worktree ? <FolderGit2 /> : <Folder />}
          <span className="clip">{thread.worktree ? name : "Local checkout"}</span>
        </span>
      )}
      {fresh && start?.repositories && (
        <RepositoryPicker
          paths={start.repositories.map(({ path }) => path)}
          picked={pickedRepositories(thread, start)}
          chosen={!!picks?.repositories}
          busy={busy}
          pick={(repositories) => patch({ start: { ...picks, kind: "worktree", repositories } })}
        />
      )}
      <span className="fill" />
      {links}
      {fresh ? (
        <button
          ref={branchButton}
          className="wt-place"
          aria-label={"Start from " + base}
          data-tip="Branch the worktree starts from"
          aria-keyshortcuts={ariaKey("chooseBranch")}
          aria-haspopup="dialog"
          aria-expanded={opened === "base"}
          disabled={busy}
          onClick={(e) => toggle("base", e.currentTarget)}
        >
          <GitBranch />
          <span className="clip">
            <span className="wt-from">From </span>
            {base}
            {fromRemote && start && !isRemoteBase(start, base) && " (remote)"}
          </span>
          <ChevronDown />
        </button>
      ) : (
        shownBranch &&
        (tools ? (
          <button
            ref={branchButton}
            className="wt-place"
            aria-label={"Branch: " + shownBranch}
            data-tip={shownBranch}
            aria-keyshortcuts={ariaKey("chooseBranch")}
            aria-haspopup="dialog"
            aria-expanded={opened === "branch"}
            disabled={busy}
            onClick={(e) => toggle("branch", e.currentTarget)}
          >
            <GitBranch />
            <span className="clip">{shownBranch}</span>
            <ChevronDown />
          </button>
        ) : (
          <span className="row clip">
            <GitBranch />
            {shownBranch}
          </span>
        ))
      )}
      {menu?.kind === "place" && (
        <ActionMenu anchor={menu.anchor} side="top" label="Workspace" items={items} onClose={close} />
      )}
      {menu?.kind === "branch" && tools && (
        <RefPicker
          anchor={menu.anchor}
          label="Branch"
          current={branch}
          pick={checkout}
          create={(name) => change({ kind: "create", name })}
          checkoutPull={tools.checkoutPull}
          close={close}
        />
      )}
      {menu?.kind === "base" && start && (
        <RefPicker
          anchor={menu.anchor}
          label="Branch to start from"
          current={head || branch}
          picked={base}
          pick={({ name }) => patch({ start: { ...picks, kind: "worktree", base: name } })}
          footer={
            <label
              className="wt-refs-remote"
              data-tip="Uses the latest commit of the branch its remote has, or your local branch if the remote has none."
            >
              <span className="fill">Start from remote</span>
              <Switch
                size="sm"
                label="Start worktree from remote"
                checked={fromRemote}
                onChange={(fromRemote) => patch({ start: { ...picks, kind: "worktree", fromRemote } })}
              />
            </label>
          }
          close={close}
        />
      )}
    </>
  );
}
