import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronRight,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  GitFork,
  GitPullRequest,
  LoaderCircle,
  Plus,
  Search,
  Settings,
  Star,
  StarOutline,
  Tag,
} from "@w-code/icons";
import type { BranchAction, Branches, Repo } from "@w-code/contracts";
import type { PullRef } from "@w-code/pulls/model";
import { shownKey } from "@w-code/preferences/keys";
import { ActionMenu, Popover, type MenuItem } from "../ui/popover";
import { shortcutText } from "../ui/shortcut";
import { useWorkspace } from "../app/workspace";
import {
  branchRows,
  canCreate,
  matcher,
  newBranchName,
  typedPull,
  type BranchView,
  type FoldRow,
  type RefRow,
} from "./branches";

export type BranchTools = {
  repo: Repo;
  /** Whether a file of this folder has unsaved edits. */
  unsaved: boolean;
  refresh: () => Promise<void>;
  /** Closes the files that Git removed and reads the new state. */
  changed: (removed: string[]) => Promise<void>;
  openChanges: () => void;
  /** Absent where worktrees cannot be made. */
  newWorktree?: () => void;
  /** Checks a pull request out and opens its thread. A number is one of this repository. */
  checkoutPull: (ref: PullRef | number, place: "worktree" | "checkout") => Promise<void>;
};
type ActionRow = {
  kind: "action";
  id: string;
  depth: 0;
  icon?: ReactNode;
  label: string;
  count?: number;
  hint?: string;
  separated?: boolean;
  disabled?: boolean;
  run: () => void;
};
type Row = ActionRow | FoldRow | RefRow;
type Form =
  { kind: "create"; from?: RefRow } | { kind: "rename" | "delete"; of: RefRow } | { kind: "revision" };

const noView: BranchView = { favorites: [], off: [] };
function savedView(key: string): BranchView {
  try {
    return { ...noView, ...JSON.parse(localStorage.getItem(key) ?? "{}") };
  } catch {
    return noView;
  }
}

/** Commits to push and to pull, like in WebStorm. */
export function Drift({ ahead = 0, behind = 0 }: { ahead?: number; behind?: number }) {
  return (
    <>
      {behind > 0 && (
        <small className="wc-behind" aria-label={behind + " behind"}>
          <ArrowDownLeft />
          {behind}
        </small>
      )}
      {ahead > 0 && (
        <small className="wc-ahead" aria-label={ahead + " ahead"}>
          <ArrowUpRight />
          {ahead}
        </small>
      )}
    </>
  );
}

export function BranchPicker({
  repo,
  unsaved,
  refresh,
  changed,
  openChanges,
  newWorktree,
  checkoutPull,
  name,
  anchor,
  close,
}: BranchTools & { name: string; anchor: HTMLElement; close: () => void }) {
  const ws = useWorkspace();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const storage = "wcode.branches." + ws.project;
  const [branches, setBranches] = useState<Branches>();
  const [view, setView] = useState(() => savedView(storage));
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const [text, setText] = useState("");
  const [form, setForm] = useState<Form>();
  const [force, setForce] = useState(false);
  const [active, move] = useState<string>();
  const [menu, setMenu] = useState<{ anchor: HTMLElement; items: MenuItem[]; label: string }>();
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ text: string; failed?: boolean }>();
  const fail = (e: unknown) =>
    setNote({ text: e instanceof Error ? e.message : String(e), failed: true });
  const alive = useRef(true);
  async function load() {
    try {
      const found = await ws.call("branches");
      if (alive.current) setBranches(found);
    } catch (e) {
      if (alive.current) fail(e);
    }
  }
  useEffect(() => {
    alive.current = true;
    void load();
    void refresh();
    return () => {
      alive.current = false;
    };
  }, [ws]);
  useEffect(() => {
    if (!menu) input.current?.focus({ preventScroll: true });
  }, [menu, form]);

  function show(next?: Form) {
    setForm(next);
    setForce(false);
    setNote(undefined);
    setText(next?.kind === "rename" ? next.of.name : "");
    move(undefined);
  }
  function change(next: BranchView) {
    setView(next);
    try {
      localStorage.setItem(storage, JSON.stringify(next));
    } catch {
      /* Storage can be disabled. */
    }
  }
  /** Runs one Git action. The menu closes when `done` is not given. */
  async function work(label: string, task: () => Promise<unknown>, done?: () => void) {
    if (busy) return;
    setBusy(label);
    setNote(undefined);
    try {
      const removed = await task();
      await changed(Array.isArray(removed) ? removed : []);
      if (!done) return close();
      await load();
      done();
    } catch (e) {
      fail(e);
      if (form?.kind === "delete") setForce(true);
    }
    setBusy("");
  }
  function act(action: BranchAction, label: string, done?: () => void) {
    const stays =
      action.kind === "rename" || action.kind === "delete" || (action.kind === "create" && !action.from);
    if (unsaved && !stays) return fail("Save your unsaved files first.");
    void work(label, () => ws.call("branchAction", action), done);
  }
  const checkout = (row: RefRow) => act({ kind: "checkout", ref: row.ref }, "Checking out " + row.name);
  const { head, upstream, ahead = 0 } = repo.checkout ?? {};
  const attached = repo.branch !== "(detached)";
  const published = upstream === "origin/" + repo.branch;
  const canPush = attached && !!head && !(published && !ahead);
  const update = () =>
    act({ kind: "update" }, "Updating", () => setNote({ text: `Up to date with ${upstream}.` }));
  const push = () =>
    void work(
      "Pushing",
      () => ws.call("push", head!),
      () => setNote({ text: `Pushed to origin/${repo.branch}.` }),
    );
  const fetch = () =>
    void work(
      "Fetching",
      () => ws.call("fetchRemote"),
      () => setNote({ text: "Fetched the latest branches." }),
    );

  const typed = newBranchName(text);
  function submit() {
    if (!form) return;
    if (form.kind === "revision") {
      if (text.trim()) act({ kind: "revision", revision: text.trim() }, "Checking out " + text.trim());
    } else if (form.kind === "delete")
      act({ kind: "delete", ref: form.of.ref, force }, "Deleting " + form.of.name, () => show());
    else if (!typed) return;
    else if (form.kind === "create")
      act({ kind: "create", name: typed, from: form.from?.ref }, "Creating " + typed);
    else act({ kind: "rename", ref: form.of.ref, name: typed }, "Renaming", () => show());
  }

  const matches = matcher(text);
  const actions: Omit<ActionRow, "kind" | "depth">[] = [
    {
      id: "update",
      icon: <ArrowDownLeft />,
      label: "Update Project",
      disabled: !upstream,
      run: update,
    },
    {
      id: "commit",
      icon: <GitCommitHorizontal />,
      label: "Commit…",
      count: repo.changes.length,
      hint: shortcutText(shownKey("changes") ?? ""),
      run: () => {
        close();
        openChanges();
      },
    },
    { id: "push", icon: <ArrowUpRight />, label: "Push", disabled: !canPush, run: push },
    {
      id: "new",
      icon: <Plus />,
      label: "New Branch…",
      separated: true,
      run: () => show({ kind: "create" }),
    },
    ...(newWorktree
      ? [
          {
            id: "worktree",
            icon: <GitFork />,
            label: "New Worktree…",
            run: () => {
              close();
              newWorktree();
            },
          },
        ]
      : []),
    { id: "revision", label: "Checkout Tag or Revision…", run: () => show({ kind: "revision" }) },
  ];
  const rows: Row[] = actions
    .filter((row) => matches(row.label))
    .map((row) => ({ ...row, kind: "action", depth: 0 }));
  const pull = typedPull(text);
  if (pull) {
    const number = "#" + (typeof pull === "number" ? pull : pull.number);
    const open = (place: "worktree" | "checkout") =>
      void work("Checking out " + number, () => checkoutPull(pull, place));
    const row = { kind: "action", depth: 0 } as const;
    if (newWorktree)
      rows.push({
        ...{ ...row, id: "pull-worktree", icon: <GitFork />, run: () => open("worktree") },
        label: `Check out ${number} in a separate worktree`,
      });
    rows.push({
      ...{ ...row, id: "pull-here", icon: <GitPullRequest />, run: () => open("checkout") },
      label: `Check out ${number} in this repository`,
    });
  }
  if (branches) {
    rows.push(...branchRows(branches, repo.branch, text, view, toggled));
    if (!pull && canCreate(branches, typed))
      rows.push({
        kind: "action",
        id: "named",
        depth: 0,
        icon: <Plus />,
        label: `New Branch “${typed}”`,
        separated: true,
        run: () => act({ kind: "create", name: typed }, "Creating " + typed),
      });
  }
  const searching = !!text.trim();
  const usable = rows.filter((row) =>
    row.kind === "action" ? !row.disabled : row.kind === "ref" || !searching,
  );
  const chosen = usable.find((row) => row.id === active) ?? usable[0];
  const rowNode = (row: Row) => document.getElementById(id + row.id);
  useLayoutEffect(() => {
    if (chosen) rowNode(chosen)?.scrollIntoView({ block: "nearest" });
  }, [chosen?.id]);

  function toggle(row: FoldRow) {
    const next = new Set(toggled);
    if (!next.delete(row.id)) next.add(row.id);
    setToggled(next);
  }
  function openMenu(row: RefRow) {
    const local = row.ref.startsWith("refs/heads/");
    const items: MenuItem[] = [];
    if (row.current)
      items.push(
        { label: "Update", icon: <ArrowDownLeft />, disabled: !upstream, action: update },
        { label: "Push", icon: <ArrowUpRight />, disabled: !canPush, action: push },
      );
    else
      items.push({
        label: "Checkout",
        hint: row.elsewhere && "Open in a worktree",
        disabled: !!row.elsewhere,
        action: () => checkout(row),
      });
    items.push({
      label: `New Branch from “${row.name}”…`,
      action: () => show({ kind: "create", from: row }),
    });
    if (!row.current && attached)
      items.push({
        label: `Merge “${row.name}” into “${name}”`,
        separatorBefore: true,
        action: () => act({ kind: "merge", ref: row.ref }, "Merging " + row.name),
      });
    if (local)
      items.push({
        label: "Rename…",
        separatorBefore: true,
        action: () => show({ kind: "rename", of: row }),
      });
    if (local && !row.current)
      items.push({
        label: "Delete…",
        destructive: true,
        disabled: !!row.elsewhere,
        action: () => show({ kind: "delete", of: row }),
      });
    setMenu({ anchor: rowNode(row)!, items, label: row.name });
  }
  function run(row: Row) {
    if (busy) return;
    move(row.id);
    if (row.kind === "action") row.run();
    else if (row.kind === "ref") openMenu(row);
    else toggle(row);
  }
  function favorite({ ref }: RefRow) {
    const { favorites } = view;
    change({
      ...view,
      favorites: favorites.includes(ref) ? favorites.filter((r) => r !== ref) : [...favorites, ref],
    });
  }
  function options(target: HTMLElement) {
    const option = (key: BranchView["off"][number], label: string): MenuItem => {
      const checked = !view.off.includes(key);
      const off = checked ? [...view.off, key] : view.off.filter((item) => item !== key);
      return { label, checked, action: () => change({ ...view, off }) };
    };
    setMenu({
      anchor: target,
      label: "Branch menu options",
      items: [
        option("folders", "Group by Folder"),
        option("recent", "Show Recent"),
        option("tags", "Show Tags"),
      ],
    });
  }

  function keys(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (form) {
      if (e.key !== "Enter") return;
      e.preventDefault();
      return submit();
    }
    const at = chosen ? usable.indexOf(chosen) : -1;
    if (e.key === "Enter") {
      if (chosen) run(chosen);
    } else if (e.key === "ArrowDown") move(usable[(at + 1) % usable.length]?.id);
    else if (e.key === "ArrowUp") move(usable.at(at <= 0 ? -1 : at - 1)?.id);
    else if (searching || !chosen || chosen.kind === "action") return;
    else if (e.key === "ArrowRight") {
      if (chosen.kind === "ref") openMenu(chosen);
      else if (!chosen.open) toggle(chosen);
    } else if (e.key === "ArrowLeft") {
      if (chosen.kind === "fold" && chosen.open) toggle(chosen);
      else move(usable.slice(0, at).findLast((row) => row.depth < chosen.depth)?.id ?? chosen.id);
    } else return;
    e.preventDefault();
  }

  const fields =
    form &&
    {
      create: { label: "New branch name", button: "Create" },
      rename: { label: "New name", button: "Rename" },
      revision: { label: "Tag, branch or commit", button: "Checkout" },
      delete: { label: "", button: force ? "Delete Anyway" : "Delete" },
    }[form.kind];
  const explained =
    form?.kind === "create"
      ? `Starts from ${form.from?.name ?? name}${repo.changes.length ? " and takes your uncommitted changes along" : ""}.`
      : form?.kind === "rename"
        ? `Renames ${form.of.name} here. A branch on the remote keeps its name.`
        : form?.kind === "revision"
          ? "Opens it without a branch. Create one before you commit."
          : form && `Delete ${form.of.name} from this computer? A branch on the remote stays.`;

  function renderRow(row: Row, previous?: Row) {
    const disabled = row.kind === "action" && row.disabled;
    const separated = row.kind === "action" ? row.separated : previous?.kind === "action";
    return (
      <Fragment key={row.id}>
        {previous && separated && <div role="none" className="wc-branch-line" />}
        <div
          id={id + row.id}
          role="treeitem"
          className="wc-branch-row"
          style={{ paddingLeft: 8 + row.depth * 18 }}
          aria-level={row.depth + 1}
          aria-selected={row === chosen}
          aria-current={(row.kind === "ref" && row.current) || undefined}
          aria-expanded={row.kind === "fold" ? row.open : undefined}
          aria-disabled={disabled || undefined}
          aria-haspopup={row.kind === "ref" ? "menu" : undefined}
          aria-label={row.kind === "ref" ? row.name : row.label}
          onPointerMove={() => !menu && row !== chosen && usable.includes(row) && move(row.id)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => usable.includes(row) && run(row)}
        >
          {row.kind === "fold" ? (
            <>
              <ChevronRight className="wc-branch-fold" />
              {row.folder && <Folder />}
            </>
          ) : row.kind === "action" ? (
            (row.icon ?? <span className="wc-branch-blank" />)
          ) : row.ref.startsWith("refs/tags/") ? (
            <Tag />
          ) : (
            <button
              type="button"
              tabIndex={-1}
              className="wc-branch-mark"
              data-tip={row.favorite ? "Remove from Favorites" : "Add to Favorites"}
              aria-label={"Favorite " + row.name}
              aria-pressed={row.favorite}
              onClick={(e) => {
                e.stopPropagation();
                favorite(row);
              }}
            >
              {row.current ? <Tag /> : row.favorite ? <Star /> : <GitBranch />}
              {row.favorite ? <Star /> : <StarOutline />}
            </button>
          )}
          <span className="clip wc-branch-label">{row.label}</span>
          {row.kind === "action" && !!row.count && <small>{row.count}</small>}
          {row.kind === "ref" && <Drift ahead={row.ahead} behind={row.behind} />}
          <span className="fill" />
          {row.kind === "action" && row.hint && <small>{row.hint}</small>}
          {row.kind === "ref" && (
            <>
              <small className="clip wc-branch-upstream">
                {row.elsewhere ? "In a worktree" : row.upstream}
              </small>
              <ChevronRight />
            </>
          )}
        </div>
      </Fragment>
    );
  }

  return (
    <Popover
      anchor={anchor}
      align="start"
      label="Git branches"
      className="tb-picker wc-branches"
      onClose={close}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || !form) return;
        e.preventDefault();
        e.stopPropagation();
        if (!busy) show();
      }}
    >
      <div className="tb-pick-body" aria-busy={!!busy || !(branches || note)}>
        {form?.kind !== "delete" && (
          <div className="wc-branch-top">
            <label className="tb-pick-search">
              {busy ? <LoaderCircle className="spin" /> : form ? <GitBranch /> : <Search />}
              <input
                ref={input}
                type="text"
                role={form ? undefined : "combobox"}
                aria-label={fields?.label ?? "Search for branches and actions"}
                aria-autocomplete={form ? undefined : "list"}
                aria-haspopup={form ? undefined : "tree"}
                aria-expanded={form ? undefined : true}
                aria-controls={form ? undefined : id}
                aria-activedescendant={!form && chosen ? id + chosen.id : undefined}
                placeholder={fields?.label ?? "Search for branches and actions"}
                autoComplete="off"
                spellCheck={false}
                readOnly={!!busy}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setNote(undefined);
                  move(undefined);
                }}
                onKeyDown={keys}
              />
            </label>
            {!form && (
              <>
                <button
                  data-tip
                  aria-label="Fetch"
                  disabled={!!busy}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={fetch}
                >
                  <ArrowDownLeft />
                </button>
                <button
                  data-tip
                  aria-label="Options"
                  aria-haspopup="menu"
                  onClick={(e) => (menu ? setMenu(undefined) : options(e.currentTarget))}
                >
                  <Settings />
                </button>
              </>
            )}
          </div>
        )}
        {(busy || note) && (
          <p
            className="wc-branch-note"
            role={note?.failed ? "alert" : "status"}
            data-failed={note?.failed || undefined}
          >
            {busy ? busy + "…" : note?.text}
          </p>
        )}
        {fields ? (
          <div className="wc-branch-form" key={String(force)}>
            <p>{explained}</p>
            <div className="row">
              <button autoFocus={force} onClick={() => !busy && show()}>
                Cancel
              </button>
              <button
                className={form?.kind === "delete" ? "wc-branch-delete" : "primary"}
                autoFocus={form?.kind === "delete" && !force}
                disabled={form?.kind !== "delete" && !text.trim()}
                onClick={submit}
              >
                {fields.button}
              </button>
            </div>
          </div>
        ) : (
          <div id={id} role="tree" aria-label="Branches and actions" className="wc-branch-tree scroll">
            {rows.map((row, i) => renderRow(row, rows[i - 1]))}
          </div>
        )}
      </div>
      {menu && (
        <ActionMenu
          anchor={menu.anchor}
          items={menu.items}
          label={menu.label}
          side={menu.anchor.role === "treeitem" ? "right" : "bottom"}
          onClose={() => setMenu(undefined)}
        />
      )}
    </Popover>
  );
}
