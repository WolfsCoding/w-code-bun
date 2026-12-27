import { useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { X } from "@w-code/icons";
import { FileTree } from "@pierre/trees/react";
import { ariaKey, commandOf } from "@w-code/preferences/keys";
import type { FileGroups } from "@w-code/preferences/fileGroups";
import { nestingRules } from "@w-code/preferences/nesting";
import type { Info, Repo, Theme } from "@w-code/contracts";
import { Actions, type Action, type ExplorerActions } from "./Actions";
import { groupPath } from "./arrange";
import { bare, parent, within } from "./paths";
import { useExplorerTree } from "./useExplorerTree";
import { mention } from "./tabs";
import { pierreTreeStyle, titleClippedPierreTreeRow } from "./theme";
import { useWorkspace } from "../app/workspace";
import { mentionType } from "../chat/mentions";
import { usePreferences } from "../settings/context";
import { SearchField } from "../ui/TextField";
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
  toggleIgnored: () => void;
  hiddenPaths: string[];
  setHidden: (path: string, hidden: boolean) => void;
  setGroups: (groups: FileGroups) => void;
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
  toggleIgnored,
  hiddenPaths,
  setHidden,
  setGroups,
  repo,
}: Props) {
  const ws = useWorkspace();
  const { showHiddenFiles, showIgnoredFiles, fileNesting, fileNestingPatterns, fileGroups } =
    usePreferences();
  const arrangement = useMemo(
    () => ({ rules: fileNesting ? nestingRules(fileNestingPatterns) : [], groups: fileGroups }),
    [fileNesting, fileNestingPatterns, JSON.stringify(fileGroups)],
  );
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
    showIgnoredFiles,
    hiddenPaths,
    arrangement,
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
  function filter() {
    edit(true);
    search.current?.select();
  }
  useEffect(() => {
    if (editing) search.current?.focus();
  }, [editing]);
  const restoreFocus = useRef(false);
  function closeFilter() {
    restoreFocus.current = true;
    edit(false);
    setQuery("");
  }
  useEffect(() => {
    if (restoreFocus.current) {
      restoreFocus.current = false;
      focusTree();
    }
  }, [editing, query]);
  function openMenu(row: string, x: number, y: number, keyboard = false) {
    const { path, group } = state.resolve(row);
    const selection = tree.getSelectedPaths();
    const files = (selection.includes(row) ? selection : [row])
      .map((row) => state.resolve(row).path)
      .filter((path) => path && !path.endsWith("/"));
    show({ kind: "menu", path, group, files, x, y, keyboard });
  }
  const empty = searching ? state.noMatches : state.empty;
  function hideable(path: string) {
    const chosen = hiddenPaths.includes(path);
    if (!path || (!chosen && within(new Set(hiddenPaths), path))) return;
    return { hidden: chosen, toggle: () => setHidden(path, !chosen) };
  }
  const treeProps: ComponentProps<typeof FileTree> = {
    model: tree,
    className: "explorer-tree",
    onPointerOver: titleClippedPierreTreeRow,
    onClickCapture(e) {
      const node = row(e.nativeEvent);
      const at = node?.dataset.itemPath ?? "";
      const { path, parent } = state.resolve(at);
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
      if (parent) {
        // The tree would only open and close the row. That is for its arrow, the rest is the file.
        e.stopPropagation();
        const arrow = node!.querySelector("[data-icon-name='file-tree-icon-chevron']")!;
        const item = tree.getItem(at);
        if (e.detail && e.clientX >= arrow.getBoundingClientRect().left) {
          if (item && "toggle" in item) item.toggle();
          return;
        }
        state.pick(at);
      }
      const selection = tree.getSelectedPaths();
      if (selection.length === 1 && selection[0] === at) {
        if (e.detail >= 2) {
          state.selected.current = path;
          actions.open(path);
        } else {
          state.selected.current = active === path ? "" : path;
          actions.preview(path);
        }
      }
    },
    onDragStartCapture(e) {
      const path = row(e.nativeEvent)?.dataset.itemPath;
      if (!path) return;
      const selection = tree.getSelectedPaths();
      const paths = selection.includes(path) ? selection : [path];
      state.dragging.current = paths;
      const dragged = paths.flatMap((p) => {
        const { path, group } = state.resolve(p);
        return group === undefined ? path || [] : state.filesIn(p);
      });
      const text = dragged.map((p) => mention(bare(p))).join(" ");
      e.dataTransfer.setData(mentionType, text);
      e.dataTransfer.setData("text/plain", text);
    },
    onDragEnd() {
      for (const path of state.dragging.current) tree.getItem(path)?.deselect();
      state.dragging.current = [];
    },
  };
  return (
    <section
      className={"explorer" + (maximized ? " explorer-maximized" : "")}
      aria-label="File explorer"
      onWheel={() => (state.follow.current = "")}
      onPointerDown={() => (state.follow.current = "")}
      tabIndex={empty ? 0 : -1}
      onContextMenuCapture={(e) => {
        if (action || e.target === search.current) return;
        e.preventDefault();
        e.stopPropagation();
        openMenu(row(e.nativeEvent)?.dataset.itemPath ?? "", e.clientX, e.clientY);
      }}
      onKeyDownCapture={(e) => {
        if (action || e.nativeEvent.isComposing) return;
        state.follow.current = "";
        if (commandOf(e) === "find") {
          e.preventDefault();
          filter();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (editing || query) closeFilter();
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
        const at = node ? tree.getFocusedPath() || node.dataset.itemPath! : "";
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          e.preventDefault();
          e.stopPropagation();
          const rect = (node ?? e.currentTarget).getBoundingClientRect();
          openMenu(at, rect.left + 24, node ? rect.bottom : rect.top + 32, true);
          return;
        }
        if (!node) return;
        const { path, group } = state.resolve(at);
        if (e.key === "F2" || e.key === "Delete") {
          e.preventDefault();
          e.stopPropagation();
          if (group === undefined) show({ kind: e.key === "F2" ? "Rename" : "Delete", path });
          else if (e.key === "F2") show({ kind: "Rename group", path, group });
        } else if (e.key === "Enter" && path && !path.endsWith("/")) {
          e.stopPropagation();
          e.preventDefault();
          actions.open(path);
        }
      }}
    >
      <div className="explorer-toolbar">
        <strong>Files</strong>
      </div>
      {(editing || query) && (
        <SearchField
          className="explorer-filter"
          ref={search}
          role="searchbox"
          placeholder="Filter files"
          aria-keyshortcuts={ariaKey("find")}
          aria-label={"Filter " + ws.name + " files"}
          onFocus={() => edit(true)}
          onBlur={(e) => {
            if (!e.currentTarget.parentElement?.contains(e.relatedTarget)) edit(false);
          }}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        >
          <button data-tip aria-label="Close file filter" onClick={closeFilter}>
            <X />
          </button>
        </SearchField>
      )}
      {state.error && (
        <button className="explorer-error" onClick={refresh}>
          {state.error} Click to retry.
        </button>
      )}
      {state.truncated && <p className="muted">More matches available. Refine your search.</p>}
      <div className="panel-body explorer-body">
        {(!state.ready || finding) && !state.error ? (
          <p role="status" className="muted">
            Loading files…
          </p>
        ) : empty && !state.error ? (
          <p role="status" className="muted">
            {searching
              ? "No matching files."
              : showHiddenFiles && showIgnoredFiles
                ? "This folder is empty."
                : "No visible files."}
          </p>
        ) : null}
        <FileTree
          key={searching ? "search" : "files"}
          aria-label={ws.name + " files"}
          {...treeProps}
          style={{
            ...pierreTreeStyle(theme === "light" ? "light" : "dark"),
            visibility: empty || finding ? "hidden" : "visible",
          }}
        />
      </div>
      {action && (
        <Actions
          key={action.kind}
          hide={"group" in action && action.group ? undefined : hideable(bare(action.path))}
          setGroups={(groups, name) => {
            // Files of other folders are in a group of the same name there.
            const files = "files" in action ? action.files : [action.path];
            if (name) for (const file of files) state.expand(groupPath(parent(file), name));
            setGroups(groups);
          }}
          filter={filter}
          toggleAll={state.hasFolders && !searching ? state.toggleAll : undefined}
          collapse={state.collapse}
          maximized={maximized}
          toggleMaximized={() => maximize(!maximized)}
          {...{ action, show, info, actions, toggleHidden, toggleIgnored, refresh, error }}
        />
      )}
    </section>
  );
}
