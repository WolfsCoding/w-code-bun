import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  GitBranch,
  GitFork,
  LockKeyhole,
  Plus,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { Preferences } from "../../packages/preferences";
import type { Worktree, WorktreeCatalog, WorktreeRequest } from "../../packages/protocol";
import { call } from "./api";
import "./worktrees.css";

export function Worktrees({
  desktop,
  thread,
  preferences: { branchPrefix, worktreeFromRemote },
  close,
}: {
  desktop: boolean;
  thread: string;
  preferences: Pick<Preferences, "branchPrefix" | "worktreeFromRemote">;
  close: () => void;
}) {
  const prefix = branchPrefix && branchPrefix.replace(/\/+$/, "") + "/";
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [catalog, setCatalog] = useState<WorktreeCatalog>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("Loading worktrees…");
  const [query, search] = useState("");
  const [index, highlight] = useState(0);
  const [creating, create] = useState(false);
  const [branch, setBranch] = useState(prefix);
  const [base, setBase] = useState("");
  const [copyContext, setCopyContext] = useState(false);
  const selectedBase = catalog?.bases.find((item) => item.ref === base);
  const destination = desktop ? "window" : "tab";

  async function refresh() {
    setCopyContext(false);
    setBusy("Loading worktrees…");
    setError("");
    try {
      const data = await call("worktrees", thread);
      setCatalog(data);
      const current = data.trees.find((tree) => tree.current);
      const fallback = data.bases.find((item) => item.ref === current?.branch) ?? data.bases[0];
      setBase((previous) =>
        data.bases.some((item) => item.ref === previous) ? previous : (fallback?.ref ?? ""),
      );
      highlight(0);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    void refresh();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (!busy) input.current?.focus();
  }, [busy, creating]);
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, query, creating]);

  async function launch(request: WorktreeRequest) {
    if (busy) return;
    // Reserve the new tab inside the user gesture. Never send a capability to a named window.
    const tab = desktop ? null : window.open("about:blank", "_blank");
    if (!desktop && !tab) {
      setError("Allow pop-ups to open a worktree in a new tab.");
      return;
    }
    if (tab) tab.opener = null;
    setBusy(request.kind === "create" ? "Creating worktree…" : "Opening worktree…");
    setError("");
    try {
      const { url } = await call("openWorktree", request);
      if (tab) {
        if (!url || tab.closed) throw Error("Tab closed. Refresh the list to reopen this worktree.");
        tab.location.replace(url);
      }
      close();
    } catch (e) {
      tab?.close();
      setError((e as Error).message);
      setBusy("");
    }
  }

  function switchMode(value: boolean) {
    setCopyContext(false);
    setError("");
    create(value);
  }
  const filtered = (catalog?.trees ?? []).filter((tree) =>
    [tree.branch, tree.path, tree.head, tree.status, tree.link]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const choices = filtered.filter((tree) => !tree.unavailable && !tree.current);
  const canCreate = !!catalog?.bases.length;
  const count = choices.length + Number(canCreate);
  function choose(tree?: Worktree) {
    if (tree) void launch({ kind: "open", path: tree.path });
    else if (canCreate) switchMode(true);
  }

  return (
    <dialog
      ref={dialog}
      className="worktrees"
      data-creating={creating}
      aria-labelledby="worktrees-title"
      onMouseDown={(event) => {
        if (event.target === dialog.current && !busy) close();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) creating ? switchMode(false) : close();
      }}
    >
      <div className="wt-content">
        <div className="row wt-title">
          {creating && (
            <button title="Back to worktrees" disabled={!!busy} onClick={() => switchMode(false)}>
              <ArrowLeft />
            </button>
          )}
          <strong id="worktrees-title" className="fill">
            {creating ? "New Worktree" : "Manage Worktrees"}
          </strong>
          <button title="Refresh worktrees" disabled={!!busy} onClick={refresh}>
            <RefreshCw />
          </button>
          <button title="Close worktrees" disabled={!!busy} onClick={close}>
            <X />
          </button>
        </div>
        {creating ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (selectedBase && branch.trim())
                void launch({
                  kind: "create",
                  branch: branch.trim(),
                  ...selectedBase,
                  context: copyContext ? catalog?.context : undefined,
                });
            }}
          >
            <label>
              Base branch
              <div className="row wt-field">
                <GitBranch />
                <select
                  aria-label="Base branch"
                  value={base}
                  disabled={!!busy}
                  onChange={(event) => setBase(event.target.value)}
                >
                  {catalog?.bases.map((item) => (
                    <option key={item.ref} value={item.ref}>
                      {item.ref}
                    </option>
                  ))}
                </select>
                {worktreeFromRemote ? (
                  <small>Latest from remote</small>
                ) : (
                  <code>{selectedBase?.commit.slice(0, 8)}</code>
                )}
              </div>
            </label>
            <label>
              New branch
              <div className="row wt-field">
                <GitFork />
                <input
                  ref={input}
                  placeholder="w/feature-name"
                  aria-label="New branch"
                  autoComplete="off"
                  spellCheck={false}
                  value={branch}
                  disabled={!!busy}
                  onChange={(event) => {
                    setBranch(event.target.value);
                    setError("");
                  }}
                />
              </div>
            </label>
            <small>Opens a fresh thread in a new {destination}. Uncommitted changes stay here.</small>
            {catalog?.context && (
              <section className="wt-context">
                <strong>Last request in this thread</strong>
                <p>{catalog.context.text}</p>
                <label>
                  <input
                    type="checkbox"
                    checked={copyContext}
                    disabled={!!busy}
                    onChange={(event) => setCopyContext(event.target.checked)}
                  />
                  Copy this request to a local draft
                </label>
                <small>
                  Check for secrets first. The read-only draft stays local until you send it.
                </small>
              </section>
            )}
            <div className="row wt-actions">
              <button type="button" disabled={!!busy} onClick={() => switchMode(false)}>
                Cancel
              </button>
              <button
                type="submit"
                className="wt-primary"
                disabled={!!busy || !branch.trim() || branch === prefix || !selectedBase}
              >
                Create and Open
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="row wt-field">
              <Search />
              <input
                ref={input}
                placeholder="Search worktrees by branch or folder"
                aria-label="Search worktrees"
                value={query}
                disabled={!!busy}
                role="combobox"
                aria-expanded="true"
                aria-controls="wt-results"
                aria-activedescendant={count ? "wt-" + index : undefined}
                onChange={(e) => {
                  search(e.target.value);
                  highlight(0);
                }}
                onKeyDown={(e) => {
                  if (!count || e.nativeEvent.isComposing) return;
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    highlight((index + (e.key === "ArrowDown" ? 1 : -1) + count) % count);
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    choose(choices[index]);
                  }
                }}
              />
            </div>
            <div id="wt-results" className="scroll" role="listbox" aria-label="Worktrees">
              {filtered.map((tree) => {
                const i = choices.indexOf(tree);
                return (
                  <button
                    type="button"
                    key={tree.path}
                    role="option"
                    aria-selected={i === index}
                    id={i >= 0 ? "wt-" + i : undefined}
                    disabled={!!busy || i < 0}
                    className="wt-tree"
                    title={tree.path}
                    onMouseMove={() => {
                      if (i >= 0) highlight(i);
                    }}
                    onClick={() => choose(tree)}
                  >
                    {tree.current ? <Check /> : <GitBranch />}
                    <span className="clip">{tree.branch || "Detached HEAD"}</span>
                    <small className="clip fill">{tree.link ?? tree.path.split(/[\\/]/).pop()}</small>
                    <small className="wt-status" data-status={tree.status}>
                      {tree.locked && <LockKeyhole aria-hidden="true" />}
                      {tree.status}
                    </small>
                    {tree.current ? (
                      <small>Current</small>
                    ) : (
                      !tree.unavailable && (
                        <>
                          <code>{tree.head.slice(0, 8)}</code>
                          <ArrowUpRight />
                        </>
                      )
                    )}
                  </button>
                );
              })}
              {catalog && !filtered.length && <p>No matching worktrees</p>}
              {canCreate && (
                <button
                  role="option"
                  id={"wt-" + choices.length}
                  className="wt-new"
                  aria-selected={index === choices.length}
                  disabled={!!busy}
                  onMouseMove={() => highlight(choices.length)}
                  onClick={() => choose()}
                >
                  <Plus />
                  New Worktree…
                </button>
              )}
            </div>
          </>
        )}
        {busy && <p role="status">{busy}</p>}
        {catalog && !canCreate && <p>Make a first commit before creating a worktree.</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </dialog>
  );
}
