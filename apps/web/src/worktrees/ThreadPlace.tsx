// Follows T3 Code's BranchToolbarEnvModeSelector and BranchToolbarBranchSelector.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, Folder, FolderGit2, GitBranch, Search } from "@w-code/icons";
import type { Thread } from "@w-code/contracts";
import type { WorktreeStart } from "@w-code/contracts/worktree";
import { useWorkspace } from "../app/workspace";
import { usePreferences } from "../settings/context";
import { ActionMenu, Popover, type MenuItem } from "../ui/popover";
import { RepositoryPicker } from "./RepositoryPicker";
import {
  canMove,
  moveTo,
  pickedBase,
  pickedRepositories,
  previousWorktree,
  startsInWorktree,
} from "./start";
import "./worktrees.css";

const nameOf = (path: string) => path.split(/[\\/]/).pop()!;

/** Where a thread works. Until its first message is sent, the user can pick another place. */
export function ThreadPlace({
  thread,
  threads,
  branch,
  head,
  several,
  busy,
  patch,
}: {
  thread: Thread;
  threads: Thread[];
  /** The branch of a thread that is on the list. */
  branch: string;
  /** What its folder has checked out: empty when not known yet, absent without worktrees. */
  head?: string;
  /** Each model gets a worktree of its own. */
  several: boolean;
  busy: boolean;
  patch: (change: Partial<Thread>) => void;
}) {
  const ws = useWorkspace();
  const preferences = usePreferences();
  const movable = head !== undefined && canMove(thread);
  const [read, setRead] = useState<{ ws: typeof ws; start: WorktreeStart | null }>();
  // Another folder has another branch to start from.
  const start = read?.ws === ws ? read.start : null;
  const [menu, open] = useState<{ kind: "place" | "base"; anchor: HTMLElement }>();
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
  const { id, draft } = thread;
  const opening = useRef({ id, draft });
  const asked = useRef({ at: 0, ref: "", ws });
  useEffect(() => {
    // A draft that is only looked at makes none.
    if (opening.current.id !== id) opening.current = { id, draft };
    if (!movable || !start || !ref || !draft.trim() || draft === opening.current.draft) return;
    const last = asked.current;
    // The host keeps it for five minutes after the last time it is asked.
    if (last.ws === ws && last.ref === ref && Date.now() - last.at < 60_000) return;
    asked.current = { at: Date.now(), ref, ws };
    ws.call("prepareWorktree", ref).catch(() => {});
  }, [ws, movable, start, ref, id, draft]);

  const name = thread.worktree ? nameOf(thread.worktree) : "Current checkout";
  if (!movable || !(start || head))
    return (
      <>
        <span className="row chat-local">
          <Folder />
          {name}
        </span>
        {branch && (
          <span className="row clip">
            <GitBranch />
            {branch}
          </span>
        )}
      </>
    );

  const fresh = several || chosen;
  const label = fresh ? "New worktree" : name;
  const base = pickedBase(thread) ?? start?.base ?? head;
  const picks = thread.start?.kind === "worktree" ? thread.start : undefined;
  const previous = start && previousWorktree(thread, threads, start);
  const move = (worktree?: string) =>
    patch({ ...moveTo(thread, worktree), start: { kind: "checkout" } });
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
  const toggle = (kind: "place" | "base", anchor: HTMLElement) =>
    open(opened === kind ? undefined : { kind, anchor });
  return (
    <>
      <button
        className="wt-place"
        aria-label={"Workspace: " + label}
        data-tip={several ? "Each model starts in its own worktree." : "Workspace"}
        aria-haspopup="menu"
        aria-expanded={opened === "place"}
        disabled={busy || several}
        onClick={(e) => toggle("place", e.currentTarget)}
      >
        {fresh || thread.worktree ? <FolderGit2 /> : <Folder />}
        <span className="clip">{label}</span>
        {!several && <ChevronDown />}
      </button>
      {fresh ? (
        <button
          className="wt-place"
          aria-label={"Start from " + base}
          data-tip="Branch the worktree starts from"
          aria-haspopup="listbox"
          aria-expanded={opened === "base"}
          disabled={busy}
          onClick={(e) => toggle("base", e.currentTarget)}
        >
          <GitBranch />
          <span className="clip">
            <span className="wt-from">From </span>
            {base}
          </span>
          <ChevronDown />
        </button>
      ) : (
        branch && (
          <span className="row clip">
            <GitBranch />
            {branch}
          </span>
        )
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
      {menu?.kind === "place" && (
        <ActionMenu
          anchor={menu.anchor}
          side="top"
          label="Workspace"
          items={items}
          onClose={() => open(undefined)}
        />
      )}
      {menu?.kind === "base" && start && (
        <BasePicker
          anchor={menu.anchor}
          base={base}
          branches={start.bases.map(({ ref }) => ref)}
          pick={(ref) => {
            patch({ start: { ...picks, kind: "worktree", base: ref } });
            open(undefined);
          }}
          close={() => open(undefined)}
        />
      )}
    </>
  );
}

// Focus stays in the search field, which names the highlighted row with aria-activedescendant.
function BasePicker({
  anchor,
  base,
  branches,
  pick,
  close,
}: {
  anchor: HTMLElement;
  base: string;
  branches: string[];
  pick: (ref: string) => void;
  close: () => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, move] = useState(base);
  const wanted = query.trim().toLowerCase();
  const rows = branches.filter((ref) => ref.toLowerCase().includes(wanted));
  const index = Math.max(0, rows.indexOf(active));
  useLayoutEffect(() => {
    document.getElementById(id + index)?.scrollIntoView({ block: "nearest" });
  }, [id, index]);
  return (
    <Popover
      anchor={anchor}
      side="top"
      align="start"
      label="Branch to start from"
      className="tb-picker"
      onClose={close}
    >
      <div className="tb-pick-body">
        <label className="tb-pick-search">
          <Search />
          <input
            type="text"
            role="combobox"
            aria-label="Search branches"
            aria-autocomplete="list"
            aria-expanded
            aria-controls={id}
            aria-activedescendant={rows.length ? id + index : undefined}
            placeholder="Search branches..."
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
              if (e.key === "ArrowDown") move(rows[(index + 1) % rows.length]);
              else if (e.key === "ArrowUp") move(rows.at(index - 1)!);
              else if (e.key === "Enter" && rows[index]) pick(rows[index]);
              else return;
              e.preventDefault();
            }}
          />
        </label>
        {!rows.length && <p className="tb-pick-empty">No matching branches.</p>}
        <div
          id={id}
          role="listbox"
          aria-label="Branches"
          className="tb-pick-list scroll"
          hidden={!rows.length}
        >
          {rows.map((ref, i) => (
            <div
              key={ref}
              id={id + i}
              role="option"
              aria-selected={ref === base}
              data-active={i === index || undefined}
              onPointerMove={() => i !== index && move(ref)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(ref)}
            >
              <GitBranch />
              <span className="clip fill">{ref}</span>
              {ref === base && <Check />}
            </div>
          ))}
        </div>
      </div>
    </Popover>
  );
}
