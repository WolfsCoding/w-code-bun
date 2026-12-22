import { useEffect, useRef, useState, type ComponentType } from "react";
import {
  BookMarked,
  Check,
  ChevronDown,
  ChevronRight,
  Files,
  FileSymlink,
  GitBranch,
  GitCompare,
  Maximize,
  Minimize,
  Minus,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import type { CommitOptions, GitAction, GitEntry, GitScope, Info, Repo } from "../../packages/protocol";
import { useWorkspace } from "./workspace";
import type { Review } from "./changes-diff";
import "./changes.css";

type Props = {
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
  error: (error: unknown) => void;
};
const scopes = ["staged", "unstaged"] as const;
const labels = { staged: "Staged Changes", unstaged: "Changes" };
const actions = { staged: "Unstage", unstaged: "Stage" };
const settings = {
  signOff: "Sign off commit",
  whitespace: "Check whitespace and conflict markers",
  todos: "Check new TODOs and FIXMEs",
};
const drafts = new Map<string, { message: string; options: CommitOptions }>();

// Keep draft generation local. Never send the index to a provider.
function suggestMessage(files: GitEntry[]) {
  const verbs: Record<string, string> = { A: "Add", D: "Remove", R: "Rename", M: "Update" };
  const verb = files.every((file) => file.status === files[0].status)
    ? (verbs[files[0].status] ?? "Update")
    : "Update";
  const names = files.map((file) => file.path.split("/").at(-1)).join(", ");
  if (names.length <= 60 && files.length <= 3) return verb + " " + names;
  return (
    verb +
    " " +
    files.length +
    (files.length === 1 ? " file" : " files") +
    "\n\n" +
    files.map((file) => "- " + file.status + " " + file.path).join("\n")
  );
}

export function Changes({
  repo,
  info,
  visible,
  refresh,
  open,
  dirty,
  buffers,
  review,
  setReview,
  error,
  FileIcon,
}: Props) {
  const ws = useWorkspace();
  const { checkout, branch } = repo;
  const [collapsed, setCollapsed] = useState({ staged: false, unstaged: false });
  const [busy, setBusy] = useState(false);
  const [maximized, maximize] = useState(false);
  const [popup, show] = useState<"actions" | "settings" | "commit" | GitScope | null>(null);
  const [selection, select] = useState<string[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  const key = JSON.stringify([ws.root, branch]);
  const draft = drafts.get(key) ?? { message: "", options: {} };
  const [, redraw] = useState(0);
  function update(patch: Partial<typeof draft>) {
    drafts.set(key, { ...draft, ...patch });
    redraw((n) => n + 1);
  }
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
    show(null);
  }, [checkout?.revision]);
  useEffect(() => {
    const field = input.current;
    if (field) {
      field.style.height = "auto";
      field.style.height = field.scrollHeight + 2 + "px";
    }
  }, [draft.message, visible, !!checkout]);
  const blocked = busy || !!checkout?.readOnly;
  const canCommit = !blocked && !!checkout?.staged.length && !!draft.message.trim();
  async function run(action: GitAction) {
    if (blocked) return;
    if (action.kind === "stage" && action.paths.some(dirty)) {
      error("Save unsaved edits before staging these files.");
      return;
    }
    show(null);
    setBusy(true);
    try {
      await ws.call("gitAction", action);
      if (action.kind === "commit") update({ message: "", options: { ...draft.options, author: "" } });
    } catch (e) {
      error(e);
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  function change(scope: GitScope, paths: string[]) {
    if (checkout)
      void run({ kind: scope === "staged" ? "unstage" : "stage", paths, revision: checkout.revision });
  }
  function commit() {
    if (canCommit && checkout) void run({ kind: "commit", revision: checkout.revision, ...draft });
  }
  function preview(scope: GitScope, path?: string) {
    show(null);
    maximize(false);
    const buffer =
      scope === "unstaged" && path && Object.hasOwn(buffers, path) ? buffers[path] : undefined;
    setReview({ scope, path, buffer, refresh, error });
  }
  function renderGroup(scope: GitScope, files: GitEntry[]) {
    if (!files.length) return null;
    const Icon = scope === "staged" ? Minus : Plus;
    const action = actions[scope];
    return (
      <section key={scope} aria-label={labels[scope]}>
        <div className="changes-row changes-group row">
          <button
            className="fill"
            aria-expanded={!collapsed[scope]}
            onClick={() => setCollapsed({ ...collapsed, [scope]: !collapsed[scope] })}
          >
            {collapsed[scope] ? <ChevronRight /> : <ChevronDown />}
            {labels[scope]}
            <span className="fill" />
            <span className="changes-count">{files.length}</span>
          </button>
          <div className="changes-actions row">
            <button data-tip aria-label="View All Changes" onClick={() => preview(scope)}>
              <Files />
            </button>
            <button
              data-tip
              aria-label={action + " All Changes"}
              disabled={blocked || files.some((f) => !!f.unavailable)}
              onClick={() =>
                change(
                  scope,
                  files.map((f) => f.path),
                )
              }
            >
              <Icon />
            </button>
          </div>
        </div>
        {!collapsed[scope] &&
          files.map((file) => {
            const { path, status, from, unavailable, deleted } = file;
            const split = path.lastIndexOf("/");
            const selected = review?.scope === scope && review.path === path;
            return (
              <div
                key={path}
                className={"changes-row changes-file row" + (selected ? " selected" : "")}
                data-status={status}
              >
                <button
                  className="fill"
                  data-tip={unavailable || (from ? from + " → " + path : path)}
                  aria-label={"Show Changes " + path}
                  onClick={() => preview(scope, path)}
                >
                  <FileIcon path={path} />
                  <span className="clip">{path.slice(split + 1)}</span>
                  <span className="fill" />
                  <span className="clip changes-description">
                    {split < 0 ? "" : path.slice(0, split) + " · "}
                    {status === "?" ? "U" : status}
                  </span>
                </button>
                <div className="changes-actions row">
                  {!deleted && status !== "D" && !unavailable && (
                    <button
                      data-tip
                      aria-label="Open File"
                      onClick={() => {
                        maximize(false);
                        open(path);
                      }}
                    >
                      <FileSymlink />
                    </button>
                  )}
                  <button
                    data-tip={unavailable || action + " Changes"}
                    aria-label={action + " " + path}
                    disabled={blocked || !!unavailable}
                    onClick={() => change(scope, [path])}
                  >
                    <Icon />
                  </button>
                </div>
              </div>
            );
          })}
      </section>
    );
  }
  return (
    <div
      className={"changes fill" + (maximized ? " maximized" : "")}
      aria-busy={busy}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          if (popup) show(null);
          else maximize(false);
        }
      }}
    >
      <div className="panel-title row">
        Git Changes
        <span className="fill" />
        {checkout && (
          <button
            data-tip
            aria-label="Git Actions"
            aria-expanded={popup === "actions"}
            onClick={() => show("actions")}
          >
            <GitBranch />
          </button>
        )}
        <button data-tip aria-label="Refresh" disabled={busy} onClick={() => void refresh()}>
          <RefreshCw />
        </button>
        <button
          data-tip
          aria-label={maximized ? "Restore Panel" : "Maximize Panel"}
          onClick={() => maximize(!maximized)}
        >
          {maximized ? <Minimize /> : <Maximize />}
        </button>
      </div>
      {!checkout ? (
        <p className="muted">This folder is not a Git repository.</p>
      ) : (
        <>
          <div className="changes-repo row">
            <BookMarked />
            <span className="clip fill" data-tip={ws.name}>
              {ws.name}
            </span>
            <GitBranch />
            <span className="clip" data-tip={branch}>
              {branch === "(detached)" ? "Detached HEAD" : branch}
            </span>
            {(checkout.ahead > 0 || checkout.behind > 0) && (
              <span>
                {checkout.behind}↓ {checkout.ahead}↑
              </span>
            )}
          </div>
          <div className="changes-list scroll fill">
            {checkout.readOnly && <p className="muted">{checkout.readOnly}</p>}
            {!repo.changes.length && (
              <p className="muted">{checkout.head ? "No changes." : "No commits yet."}</p>
            )}
            {scopes.map((scope) => renderGroup(scope, checkout[scope]))}
          </div>
          <div className="changes-commit">
            <textarea
              ref={input}
              aria-label="Commit Message"
              disabled={busy}
              placeholder="Commit message (Ctrl+Enter)"
              value={draft.message}
              onChange={(e) => update({ message: e.target.value })}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  commit();
                }
              }}
            />
            <div className="row">
              <div className="row changes-submit">
                <button
                  disabled={!canCommit}
                  data-tip={
                    checkout.staged.length ? "Commit Staged Changes" : "Stage changes before committing."
                  }
                  onClick={commit}
                >
                  <Check />
                  Commit
                </button>
                <button
                  data-tip
                  aria-label="Commit Actions"
                  disabled={busy}
                  aria-expanded={popup === "commit"}
                  onClick={() => show("commit")}
                >
                  <ChevronDown />
                </button>
              </div>
              <span className="fill" />
              <button
                data-tip
                aria-label="Draft message from staged filenames"
                disabled={blocked || !checkout.staged.length || !!draft.message.trim()}
                onClick={() => {
                  update({ message: suggestMessage(checkout.staged) });
                  input.current?.focus();
                }}
              >
                <Sparkles />
              </button>
              <button
                data-tip
                aria-label="Commit Settings"
                aria-expanded={popup === "settings"}
                className={Object.values(draft.options).some(Boolean) ? "configured" : ""}
                disabled={busy}
                onClick={() => show("settings")}
              >
                <Settings />
              </button>
            </div>
          </div>
          {popup && (
            <>
              <div className="scrim" onMouseDown={() => show(null)} />
              {popup === "settings" ? (
                <div
                  className="popup changes-settings scroll"
                  role="dialog"
                  aria-label="Commit Settings"
                >
                  <strong>Git</strong>
                  <label>
                    Author
                    <input
                      autoFocus
                      placeholder="Name <email> or Git default"
                      value={draft.options.author ?? ""}
                      onChange={(e) => update({ options: { ...draft.options, author: e.target.value } })}
                    />
                  </label>
                  {Object.entries(settings).map(([id, label]) => (
                    <label key={id} className="row">
                      <input
                        type="checkbox"
                        checked={!!draft.options[id as keyof typeof settings]}
                        onChange={(e) =>
                          update({ options: { ...draft.options, [id]: e.target.checked } })
                        }
                      />
                      {label}
                    </label>
                  ))}
                </div>
              ) : popup === "commit" ? (
                <div
                  className="popup changes-menu changes-commit-menu"
                  role="dialog"
                  aria-label="Commit Actions"
                >
                  <button className="item" disabled={!canCommit} onClick={commit}>
                    <Check />
                    Commit
                  </button>
                  <button
                    className="item"
                    disabled={!checkout.staged.length}
                    onClick={() => preview("staged")}
                  >
                    <GitCompare />
                    Review Staged Changes
                  </button>
                  <button className="item" onClick={() => show("settings")}>
                    <Settings />
                    Commit Settings
                  </button>
                </div>
              ) : popup === "actions" ? (
                <div className="popup changes-menu" role="dialog" aria-label="Git Actions">
                  {scopes.map((scope) => (
                    <button
                      key={scope}
                      className="item"
                      disabled={!checkout[scope].length}
                      onClick={() => preview(scope)}
                    >
                      <GitCompare />
                      Review {labels[scope]}
                    </button>
                  ))}
                  <div className="rule" />
                  {scopes.map((scope) => (
                    <button
                      key={scope}
                      className="item"
                      disabled={blocked || !checkout[scope].length}
                      onClick={() => {
                        select([]);
                        show(scope);
                      }}
                    >
                      {scope === "staged" ? <Minus /> : <Plus />}
                      {actions[scope]} Selected Files
                    </button>
                  ))}
                  <button
                    className="item"
                    disabled={blocked || !checkout.staged.length}
                    onClick={() => {
                      show(null);
                      input.current?.focus();
                    }}
                  >
                    <Check />
                    Commit Staged Changes
                  </button>
                </div>
              ) : (
                <div
                  className="popup changes-menu"
                  role="dialog"
                  aria-label={actions[popup] + " Selected Files"}
                >
                  <div className="row">
                    <strong className="fill">{actions[popup]} Selected Files</strong>
                    <button data-tip aria-label="Cancel" onClick={() => show(null)}>
                      <X />
                    </button>
                  </div>
                  <div className="scroll">
                    {checkout[popup].map((file) => (
                      <label className="row" key={file.path}>
                        <input
                          type="checkbox"
                          disabled={!!file.unavailable}
                          checked={selection.includes(file.path)}
                          onChange={(e) =>
                            select(
                              e.target.checked
                                ? [...selection, file.path]
                                : selection.filter((p) => p !== file.path),
                            )
                          }
                        />
                        <span className="clip" data-tip={file.path}>
                          {file.path}
                        </span>
                      </label>
                    ))}
                  </div>
                  <button
                    className="primary"
                    disabled={!selection.length || blocked}
                    onClick={() => change(popup, selection)}
                  >
                    {actions[popup]} ({selection.length})
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
