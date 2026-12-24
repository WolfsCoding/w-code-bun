import { useEffect, useRef, useState } from "react";
import { Files, CopyMinus, FilePlus2, FolderPlus, RotateCw, Maximize, Minimize, X } from "lucide-react";
import { FileTree } from "@pierre/trees/react";
import { ariaKey, commandOf } from "../../../packages/preferences/keys";
import type { Info, Repo, Theme } from "../../../packages/protocol";
import { Actions, type Action, type ExplorerActions } from "./Actions";
import { bare, useExplorerTree } from "./useExplorerTree";
import { mention } from "./tabs";
import { pierreTreeStyle, titleClippedPierreTreeRow } from "./theme";
import { useWorkspace } from "../app/workspace";
import { usePreferences } from "../settings/context";
import "./explorer.css";

type Props = {
  info: Info;
  theme: Theme;
  active: string;
  visible: boolean;
  repo: Repo;
  revision: number;
  refresh: () => void;
  error: (e: unknown) => void;
  actions: ExplorerActions;
  toggleHidden: () => void;
};

function row(event: Event) {
  return event
    .composedPath()
    .find(
      (node): node is HTMLElement => node instanceof HTMLElement && node.hasAttribute("data-item-path"),
    );
}

export function Explorer({
  info,
  theme,
  active,
  visible,
  revision,
  refresh,
  error,
  actions,
  toggleHidden,
  repo,
}: Props) {
  const ws = useWorkspace();
  const { showHiddenFiles } = usePreferences();
  const [action, show] = useState<Action | null>(null);
  const [maximized, maximize] = useState(false);
  const [editing, edit] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const state = useExplorerTree(
    ws.root,
    active,
    visible,
    revision,
    actions.revealId,
    actions.preview,
    repo,
    showHiddenFiles,
  );
  const { tree, query, setQuery, searching, finding } = state;
  function focusTree() {
    const path = tree.getFocusedPath();
    if (path) tree.scrollToPath(path, { focus: true });
    else tree.focusFirstItem();
    tree.getFileTreeContainer()?.shadowRoot?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }
  useEffect(() => {
    if (visible && state.ready && !editing) focusTree();
  }, [visible, state.ready]);
  function selected() {
    return tree.getSelectedPaths().at(-1) || "";
  }
  const Toggle = state.collapse ? CopyMinus : Files;
  const toggleLabel = state.collapse ? "Collapse all folders" : "Expand all folders";
  const empty = searching ? state.noMatches : state.empty;
  return (
    <section
      className={"explorer" + (maximized ? " explorer-maximized" : "")}
      aria-label="File explorer"
      onWheel={() => (state.follow.current = "")}
      onPointerDown={() => (state.follow.current = "")}
      onKeyDownCapture={(e) => {
        if (action || e.nativeEvent.isComposing) return;
        state.follow.current = "";
        if (commandOf(e) === "find") {
          e.preventDefault();
          search.current?.focus();
          search.current?.select();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (query) setQuery("");
          else if (e.target === search.current) focusTree();
          else maximize(false);
          return;
        }
        if (e.target === search.current) {
          if (e.key === "ArrowDown" || e.key === "Enter") {
            e.preventDefault();
            focusTree();
          }
          return;
        }
        const node = row(e.nativeEvent);
        if (!node) return;
        const path = tree.getFocusedPath() || node.dataset.itemPath!;
        if (
          e.key === "F2" ||
          e.key === "Delete" ||
          e.key === "ContextMenu" ||
          (e.shiftKey && e.key === "F10")
        ) {
          e.preventDefault();
          e.stopPropagation();
          const rect = node.getBoundingClientRect();
          show(
            e.key === "F2" || e.key === "Delete"
              ? { kind: e.key === "F2" ? "Rename" : "Delete", path }
              : { kind: "menu", path, x: rect.left + 24, y: rect.bottom },
          );
        } else if (e.key === "Enter" && !path.endsWith("/")) {
          e.stopPropagation();
          e.preventDefault();
          actions.open(path);
        }
      }}
    >
      <div className="explorer-toolbar row">
        <input
          ref={search}
          role="searchbox"
          name="project-files-search"
          placeholder={editing ? "Search files" : "Files"}
          data-tip="Search files"
          aria-keyshortcuts={ariaKey("find")}
          onFocus={() => edit(true)}
          onBlur={() => edit(false)}
          aria-label={"Search " + ws.name + " files"}
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button
            data-tip
            aria-label="Clear search"
            onClick={() => {
              setQuery("");
              search.current?.focus();
            }}
          >
            <X />
          </button>
        )}
        <button
          data-tip
          aria-label="New file"
          onClick={() => show({ kind: "New file", path: selected() })}
        >
          <FilePlus2 />
        </button>
        <button
          data-tip
          aria-label="New folder"
          onClick={() => show({ kind: "New folder", path: selected() })}
        >
          <FolderPlus />
        </button>
        <button data-tip="Refresh" aria-label="Refresh workspace files" onClick={refresh}>
          <RotateCw className={state.pending ? "spin" : ""} />
        </button>
        {state.hasFolders && (
          <button data-tip aria-label={toggleLabel} disabled={searching} onClick={state.toggleAll}>
            <Toggle />
          </button>
        )}
        <span className="explorer-separator" />
        <button
          data-tip
          aria-label={maximized ? "Restore Files" : "Maximize Files"}
          onClick={() => maximize(!maximized)}
        >
          {maximized ? <Minimize /> : <Maximize />}
        </button>
      </div>
      {state.error && (
        <button className="explorer-error" onClick={refresh}>
          {state.error} Click to retry.
        </button>
      )}
      {state.truncated && <p className="muted">More matches available. Refine your search.</p>}
      <div
        className="panel-body explorer-body"
        onContextMenuCapture={(e) => {
          e.preventDefault();
          e.stopPropagation();
          show({
            kind: "menu",
            path: row(e.nativeEvent)?.dataset.itemPath ?? "",
            x: e.clientX,
            y: e.clientY,
          });
        }}
      >
        {(!state.ready || finding) && !state.error ? (
          <p role="status" className="muted">
            Loading files…
          </p>
        ) : empty && !state.error ? (
          <p role="status" className="muted">
            {searching
              ? "No matching files."
              : showHiddenFiles
                ? "This folder is empty."
                : "No visible files."}
          </p>
        ) : null}
        <FileTree
          model={tree}
          key={searching ? "search" : "files"}
          aria-label={ws.name + " files"}
          className="explorer-tree"
          style={{
            ...pierreTreeStyle(theme === "light" ? "light" : "dark"),
            visibility: empty || finding ? "hidden" : "visible",
          }}
          onPointerOver={titleClippedPierreTreeRow}
          onClickCapture={(e) => {
            const path = row(e.nativeEvent)?.dataset.itemPath;
            if (
              !path ||
              path.endsWith("/") ||
              e.button !== 0 ||
              e.ctrlKey ||
              e.metaKey ||
              e.shiftKey ||
              e.altKey ||
              state.dragging.current.length
            )
              return;
            if (tree.getSelectedPaths().length === 1 && selected() === path) {
              if (e.detail >= 2) {
                state.selected.current = path;
                actions.open(path);
              } else {
                state.selected.current = active === path ? "" : path;
                actions.preview(path);
              }
            }
          }}
          onDragStartCapture={(e) => {
            const path = row(e.nativeEvent)?.dataset.itemPath;
            if (!path) return;
            const selection = tree.getSelectedPaths();
            const paths = selection.includes(path) ? selection : [path];
            state.dragging.current = paths;
            const text = paths.map((p) => mention(bare(p))).join(" ");
            e.dataTransfer.setData("application/x-t3code-composer-mention", text);
            e.dataTransfer.setData("text/plain", text);
          }}
          onDragEnd={() => {
            for (const path of state.dragging.current) tree.getItem(path)?.deselect();
            state.dragging.current = [];
          }}
        />
      </div>
      {action && (
        <Actions key={action.kind} {...{ action, show, info, actions, toggleHidden, refresh, error }} />
      )}
    </section>
  );
}
