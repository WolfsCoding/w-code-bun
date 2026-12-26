// Follows T3 Code's BranchPicker, BranchToolbarBranchSelector and WorktreeBaseBranchPicker.
import { useEffect, useId, useLayoutEffect, useState, type ReactNode } from "react";
import { Check, GitBranch, GitFork, GitPullRequest, LoaderCircle, Plus, Search } from "@w-code/icons";
import type { Branches } from "@w-code/contracts";
import type { PullRef } from "@w-code/pulls/model";
import { useWorkspace } from "../app/workspace";
import { canCreate, matcher, newBranchName, typedPull } from "../navigation/branches";
import { ActionMenu, Popover } from "../ui/popover";
import { refChoices, type RefChoice } from "./refs";

type Row = { id: string; icon: ReactNode; label: string; choice?: RefChoice; run: () => void };
/** A repository can have thousands of branches. The search looks through all of them. */
const LISTED = 100;

// Focus stays in the search field, which names the highlighted row with aria-activedescendant.
export function RefPicker({
  anchor,
  label,
  current,
  picked = current,
  pick,
  create,
  checkoutPull,
  footer,
  close,
}: {
  anchor: HTMLElement;
  label: string;
  /** The branch the folder has checked out. */
  current: string;
  /** The chosen branch, where that is another one. */
  picked?: string;
  /** The picker closes when this resolves, and says why when it does not. */
  pick: (choice: RefChoice) => Promise<void> | void;
  create?: (name: string) => Promise<void>;
  checkoutPull?: (ref: PullRef | number, place: "worktree" | "checkout") => Promise<void>;
  footer?: ReactNode;
  close: () => void;
}) {
  const ws = useWorkspace();
  const id = useId();
  const [branches, setBranches] = useState<Branches>();
  const [query, setQuery] = useState("");
  const [active, move] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; name: string }>();
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  useEffect(() => {
    let stale = false;
    ws.call("branches").then(
      (found) => !stale && setBranches(found),
      (e) => !stale && fail(e),
    );
    return () => {
      stale = true;
    };
  }, [ws]);

  async function run(task: () => Promise<void> | void) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await task();
      close();
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  }
  const pull = checkoutPull && typedPull(query);
  const typed = newBranchName(query);
  const found = branches ? refChoices(branches, current).filter(({ name }) => matcher(query)(name)) : [];
  const rows: Row[] = found.slice(0, LISTED).map((choice) => ({
    id: choice.ref,
    icon: <GitBranch />,
    label: choice.name,
    choice,
    run: () => void run(() => pick(choice)),
  }));
  if (pull) {
    const number = "#" + (typeof pull === "number" ? pull : pull.number);
    rows.unshift(
      {
        ...{
          id: "pull-here",
          icon: <GitPullRequest />,
          label: `Check out ${number} in this repository`,
        },
        run: () => void run(() => checkoutPull(pull, "checkout")),
      },
      {
        ...{
          id: "pull-worktree",
          icon: <GitFork />,
          label: `Check out ${number} in a separate worktree`,
        },
        run: () => void run(() => checkoutPull(pull, "worktree")),
      },
    );
  } else if (create && branches && canCreate(branches, typed))
    rows.push({
      ...{ id: "create", icon: <Plus />, label: `Create new branch “${typed}”` },
      run: () => void run(() => create(typed)),
    });
  const chosen = active ?? found.find(({ name }) => name === picked)?.ref;
  const index = Math.max(
    0,
    rows.findIndex((row) => row.id === chosen),
  );
  useLayoutEffect(() => {
    document.getElementById(id + index)?.scrollIntoView({ block: "nearest" });
  }, [id, index, branches]);
  return (
    <Popover
      anchor={anchor}
      side="top"
      align="end"
      label={label}
      className="tb-picker wt-refs"
      onClose={close}
    >
      <div className="tb-pick-body" aria-busy={busy || (!branches && !error)}>
        <label className="tb-pick-search">
          {busy ? <LoaderCircle className="spin" /> : <Search />}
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
            readOnly={busy}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setError("");
              move(undefined);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
              if (e.key === "ArrowDown") move(rows[(index + 1) % rows.length]?.id);
              else if (e.key === "ArrowUp") move(rows.at(index - 1)?.id);
              else if (e.key === "Enter") rows[index]?.run();
              else return;
              e.preventDefault();
            }}
          />
        </label>
        {error && (
          <p className="wt-refs-note" role="alert">
            {error}
          </p>
        )}
        {!rows.length && !error && (
          <p className="tb-pick-empty">{branches ? "No matching branches." : "Loading branches..."}</p>
        )}
        <div
          id={id}
          role="listbox"
          aria-label="Branches"
          className="tb-pick-list scroll"
          hidden={!rows.length}
        >
          {rows.map(({ choice, ...row }, i) => (
            <div
              key={row.id}
              id={id + i}
              role="option"
              aria-label={row.label}
              aria-selected={!!choice && choice.name === picked}
              data-active={i === index || undefined}
              onPointerMove={() => i !== index && move(row.id)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={row.run}
              onContextMenu={(e) => {
                e.preventDefault();
                if (choice) setMenu({ at: { x: e.clientX, y: e.clientY }, name: choice.name });
              }}
            >
              {row.icon}
              <span className="clip fill">{row.label}</span>
              {choice?.badge && <small>{choice.badge}</small>}
              {choice && choice.name === picked && <Check />}
            </div>
          ))}
        </div>
        {found.length > LISTED && (
          <p className="wt-refs-note" role="status">
            Showing {LISTED} of {found.length} branches
          </p>
        )}
        {footer}
      </div>
      {menu && (
        <ActionMenu
          anchor={menu.at}
          label={menu.name}
          items={[
            {
              label: "Copy branch name",
              action: () => void navigator.clipboard.writeText(menu.name).catch(fail),
            },
          ]}
          onClose={() => setMenu(undefined)}
        />
      )}
    </Popover>
  );
}
