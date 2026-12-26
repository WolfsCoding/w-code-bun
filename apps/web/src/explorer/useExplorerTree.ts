import { useEffect, useMemo, useRef, useState } from "react";
import { useFileTree, useFileTreeSearch } from "@pierre/trees/react";
import type { GitStatus, GitStatusEntry, FileTreeVisibleRow } from "@pierre/trees";
import type { ExplorerEntry, Repo } from "@w-code/contracts";
import { useWorkspace } from "../app/workspace";
import { arrange, compareRows, iconName, type Arrange, type PlacedRow } from "./arrange";
import { fileIcon, folderIcon } from "./icons";
import { bare, parent, refinePaths, treePath, within, type PathMatches } from "./paths";
import { PIERRE_TREE_ICONS, PIERRE_TREE_UNSAFE_CSS } from "./theme";

function gitStatus(status: string): GitStatus {
  if (status === "??") return "untracked";
  if (status.includes("D")) return "deleted";
  if (status.includes("A")) return "added";
  if (status.includes("R")) return "renamed";
  return "modified";
}

function restored(key: string): string[] {
  try {
    const paths = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(paths) ? paths.filter((p) => typeof p === "string").slice(0, 100) : [];
  } catch {
    return [];
  }
}

export function useExplorerTree(
  root: string,
  active: string,
  visible: boolean,
  revision: number,
  revealId: number,
  open: (path: string) => void,
  repo: Repo,
  showHidden: boolean,
  showIgnored: boolean,
  hiddenPaths: string[],
  arrangement: Arrange,
) {
  const ws = useWorkspace();
  const storage = "wcode.explorer." + root;
  const [expanded] = useState(() => new Set(restored(storage)));
  const [listings] = useState(() => new Map<string, ExplorerEntry[]>());
  // Only the main tree has groups and nested files. `moved` leads from a file to its row there.
  const [placed] = useState(() => new Map<string, PlacedRow>());
  const [moved] = useState(() => new Map<string, string>());
  const [loading] = useState(() => new Map<string, Promise<void>>());
  const [errors] = useState(() => new Map<string, string>());
  const [, redraw] = useState(0);
  const [query, updateQuery] = useState("");
  const [revealRequest, requestReveal] = useState(0);
  function setQuery(value: string) {
    if (query.trim() && !value.trim()) {
      selected.current = "";
      requestReveal((id) => id + 1);
    }
    updateQuery(value);
  }
  const [finding, setFinding] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [searchError, setSearchError] = useState("");
  const expandAll = useRef(false);
  const syncing = useRef(false);
  const dragging = useRef<readonly string[]>([]);
  const selected = useRef("");
  const follow = useRef("");
  const chosenKey = hiddenPaths.join("\n");
  const chosen = useMemo(() => new Set(hiddenPaths), [chosenKey]);
  const statuses = useMemo<GitStatusEntry[]>(
    () => repo.changes.map(({ path, status }) => ({ path, status: gitStatus(status) })),
    [repo],
  );
  // The tree keeps the first render's callbacks, so they read the current values here.
  const latest = useRef({ open, active, showHidden, showIgnored, chosen, arrangement, statuses });
  const [folderChanges] = useState(() => new Map<string, GitStatus>());
  latest.current = { open, active, showHidden, showIgnored, chosen, arrangement, statuses };
  const searching = Boolean(query.trim());
  const options = {
    paths: [],
    density: "compact",
    itemHeight: 30,
    initialExpansion: "closed",
    flattenEmptyDirectories: true,
    icons: PIERRE_TREE_ICONS,
    unsafeCSS: PIERRE_TREE_UNSAFE_CSS,
    dragAndDrop: { canDrop: () => false },
    search: false,
    fileTreeSearchMode: "hide-non-matches",
    getRowAttributes(row: FileTreeVisibleRow) {
      const at = placed.get(row.path);
      const file = iconName(at) ?? (row.kind === "file" ? row.path : undefined);
      const folder = at ? undefined : folderIcon(bare(row.path), row.isExpanded);
      return {
        "data-folder-change": at?.kind === "file" ? undefined : folderChanges.get(row.path),
        // A group without a file name has the icon of a group.
        "data-file-icon": file ? fileIcon(file) : folder,
      };
    },
    onSelectionChange(paths: readonly string[]) {
      const { path } = resolve(paths.at(-1) ?? "");
      if (syncing.current || dragging.current.length || !path || path.endsWith("/")) return;
      selected.current = latest.current.active === path ? "" : path;
      latest.current.open(path);
    },
  } as const;

  /** What a row stands for on disk. A group stands for the folder it is in. */
  function resolve(row: string): { path: string; group?: string; parent?: boolean } {
    const at = placed.get(row);
    if (!at) return { path: row };
    return at.kind === "group" ? { path: at.folder, group: at.name } : at;
  }
  const rowOf = (path: string) => moved.get(path) ?? path;
  function shown(entry: ExplorerEntry) {
    const { showHidden, showIgnored, chosen } = latest.current;
    const hidden = entry.name.startsWith(".") || within(chosen, entry.path);
    return (showHidden || !hidden) && (showIgnored || !entry.ignored);
  }
  /** What is greyed out: ignored entries and those hidden by hand. */
  const dimmed = () =>
    [...listings.values()]
      .flat()
      .filter((e) => e.ignored || latest.current.chosen.has(e.path))
      .map(treePath);

  const { model } = useFileTree({
    ...options,
    sort: compareRows(placed),
    onExpandedChange(path, isOpen) {
      if (isOpen) {
        expanded.add(path);
        if (!placed.has(path)) void load(path, 16);
      } else {
        expanded.delete(path);
        expandAll.current = false;
      }
      remember();
    },
    renderRowDecoration: ({ item }) =>
      loading.has(item.path) ? { icon: "w-tree-icon-loading", title: "Loading…" } : null,
  });
  // A separate projection keeps temporary search ancestors out of the lazy directory cache.
  const { model: results } = useFileTree(options);
  const matches = useFileTreeSearch(results);
  const tree = searching ? results : model;
  function paintChanges() {
    const rows = latest.current.statuses.map((entry) => ({ ...entry, path: rowOf(entry.path) }));
    folderChanges.clear();
    for (const { path, status } of rows) {
      for (let dir = parent(path); dir; dir = parent(bare(dir))) {
        const old = folderChanges.get(dir);
        folderChanges.set(dir, old && old !== status ? "modified" : status);
      }
    }
    model.setGitStatus([
      ...rows,
      ...dimmed().map((path) => ({ path: rowOf(path), status: "ignored" as const })),
    ]);
  }

  /** Shows the entries of a folder that was read. Returns the groups and nesting files in it. */
  function place(dir: string) {
    const direct = (path: string) => parent(bare(path)) === dir;
    let changed = false;
    for (const [path, row] of moved) {
      if (!direct(path)) continue;
      moved.delete(path);
      placed.delete(row);
      changed = true;
    }
    for (const [path, row] of placed)
      if (row.kind === "group" && row.folder === dir) placed.delete(path);
    const { children, placed: rows } = arrange(dir, listings.get(dir) ?? [], latest.current.arrangement);
    for (const [path, row] of rows) {
      placed.set(path, row);
      if (row.kind === "file") moved.set(row.path, path);
    }
    for (const [at, paths] of children) model.replaceChildren(at || null, { paths });
    if (changed || rows.size) paintChanges();
    return [...children.keys()].slice(1);
  }
  useEffect(() => {
    if (!listings.size) return;
    const focused = resolve(model.getFocusedPath() ?? "").path;
    syncing.current = true;
    try {
      for (const dir of listings.keys()) if (!dir || model.getItem(dir)) place(dir);
      model.setExpandedPaths([...expanded]);
      if (active) model.getItem(rowOf(active))?.select();
      if (model.getItem(rowOf(focused))) model.focusPath(rowOf(focused));
    } finally {
      syncing.current = false;
    }
    redraw((v) => v + 1);
  }, [arrangement]);
  useEffect(paintChanges, [statuses, dimmed().join("\n")]);
  useEffect(() => results.setGitStatus(statuses), [statuses]);
  useEffect(() => {
    const paths = model.getSelectedPaths();
    if (paths.includes(rowOf(active))) return;
    syncing.current = true;
    for (const path of paths) model.getItem(path)?.deselect();
    if (active) model.getItem(rowOf(active))?.select();
    syncing.current = false;
  }, [active]);

  function remember() {
    try {
      const paths = [...expanded].sort((a, b) => a.split("/").length - b.split("/").length);
      localStorage.setItem(storage, JSON.stringify(paths.slice(0, 100)));
    } catch {
      /* Storage can be disabled. */
    }
    redraw((v) => v + 1);
  }

  function load(dir: string, chain = 0, force = false): Promise<void> {
    const running = loading.get(dir);
    if (running) return running;
    if (!force && listings.has(dir)) return Promise.resolve();
    const request = ws
      .call("explore", bare(dir))
      .then((listed) => {
        // After a refresh, whoever waits for this folder waits for the newer request.
        if (loading.get(dir) !== request) return loading.get(dir);
        if (dir && !model.getItem(dir)) return;
        const entries = listed.filter(shown);
        const current = new Set(entries.map(treePath));
        for (const previous of listings.get(dir) ?? []) {
          const path = treePath(previous);
          if (!previous.directory || current.has(path)) continue;
          for (const cache of [listings, placed, moved, loading, errors, expanded])
            for (const key of cache.keys()) if (key.startsWith(path)) cache.delete(key);
        }
        listings.set(dir, entries);
        errors.delete(dir);
        syncing.current = true;
        try {
          const folders = place(dir);
          const opening = entries.filter(
            (e) =>
              e.directory && ((expandAll.current && !e.ignored) || (chain > 0 && entries.length === 1)),
          );
          for (const entry of opening) expanded.add(treePath(entry));
          if ([...folders, ...current].some((path) => path.endsWith("/") && expanded.has(path)))
            model.setExpandedPaths([...expanded]);
          for (const entry of entries) {
            const path = treePath(entry);
            if (entry.directory && expanded.has(path)) void load(path, Math.max(0, chain - 1));
          }
          if (follow.current && model.getItem(rowOf(follow.current)))
            model.scrollToPath(rowOf(follow.current), { focus: false, offset: "center" });
        } finally {
          syncing.current = false;
        }
      })
      .catch((error) => {
        if (loading.get(dir) === request) errors.set(dir, String(error.message));
      })
      .finally(() => {
        if (loading.get(dir) === request) {
          loading.delete(dir);
          model.setComposition(model.getComposition());
          remember();
        }
      });
    loading.set(dir, request);
    redraw((v) => v + 1);
    return request;
  }

  useEffect(() => {
    // Old responses must not repopulate renamed or deleted directories.
    loading.clear();
    errors.clear();
    void load("", 0, true);
    for (const dir of listings.keys()) if (dir) void load(dir, 0, true);
    return () => {
      loading.clear();
    };
  }, [revision, showHidden, showIgnored, chosenKey]);

  // The split editor dispatches tab clicks directly. Clicking the current tab leaves
  // both the active path and the workbench open() counter unchanged.
  useEffect(() => {
    if (!visible || !active) return;
    function reselect(event: MouseEvent) {
      if (!(event.target instanceof Element)) return;
      const tab = event.target.closest('.we-group .tab button[aria-current="page"]');
      if (tab?.getAttribute("data-tip") !== active) return;
      selected.current = "";
      requestReveal((id) => id + 1);
    }
    document.addEventListener("click", reselect, true);
    return () => document.removeEventListener("click", reselect, true);
  }, [visible, active]);

  useEffect(() => {
    if (!visible) return;
    if (selected.current === active && active) {
      selected.current = "";
      return;
    }
    selected.current = "";
    follow.current = active;
    let cancelled = false;
    async function reveal() {
      if (active) updateQuery("");
      await load("");
      for (let end = active.indexOf("/"); end >= 0; end = active.indexOf("/", end + 1)) {
        const path = active.slice(0, end + 1);
        if (cancelled || !model.getItem(path)) return;
        expanded.add(path);
        model.setExpandedPaths([...expanded]);
        await load(path);
      }
      if (cancelled) return;
      const row = rowOf(active);
      syncing.current = true;
      try {
        for (let at = parent(bare(row)); placed.has(at); at = parent(bare(at))) expanded.add(at);
        if (row !== active) model.setExpandedPaths([...expanded]);
        for (const path of model.getSelectedPaths()) model.getItem(path)?.deselect();
        const item = active && model.getItem(row);
        if (item) {
          item.select();
          model.focusPath(row);
          model.scrollToPath(row, { focus: false, offset: "center" });
        }
      } finally {
        syncing.current = false;
      }
      remember();
    }
    void reveal();
    return () => {
      cancelled = true;
    };
  }, [active, visible, revealId, revealRequest]);

  // Keep only a complete result for this search, under the same visibility rules.
  const previousSearch = useRef<PathMatches>(undefined);
  useEffect(() => {
    previousSearch.current = undefined;
  }, [ws, revision, showHidden, showIgnored, chosenKey, searching]);
  useEffect(() => {
    const value = query.trim();
    setSearchError("");
    setTruncated(false);
    setFinding(!!value);
    if (!value) return;
    let live = true;
    const local = refinePaths(previousSearch.current, value);
    function search() {
      const request = local
        ? Promise.resolve({ entries: local, truncated: false })
        : ws.call("findPaths", value, showHidden);
      void request
        .then(({ entries, truncated }) => {
          if (!live) return;
          if (!local && !truncated)
            previousSearch.current = { needle: value.toLowerCase().slice(0, 256), entries };
          const known = [...entries, ...[...listings.values()].flat()];
          const paths = new Set(known.filter(shown).map(treePath));
          syncing.current = true;
          try {
            results.closeSearch();
            results.resetPaths([...paths]);
            results.setSearch(value);
          } finally {
            syncing.current = false;
          }
          setTruncated(truncated);
        })
        .catch((e) => {
          if (live) setSearchError(e.message);
        })
        .finally(() => {
          if (live) setFinding(false);
        });
    }
    if (local) search();
    const timer = local ? undefined : setTimeout(search, 80);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ws, query, revision, showHidden, showIgnored, chosenKey]);

  const directories = [...listings.values()].flatMap((entries) =>
    entries.filter((e) => e.directory && !e.ignored).map(treePath),
  );
  const collapse =
    expandAll.current || (directories.length > 0 && directories.every((p) => expanded.has(p)));
  function toggleAll() {
    expandAll.current = !collapse;
    if (collapse) expanded.clear();
    else for (const path of directories) expanded.add(path);
    model.setExpandedPaths([...expanded]);
    if (!collapse) for (const path of directories) void load(path);
    remember();
  }

  return {
    tree,
    resolve,
    filesIn: (group: string) =>
      Array.from(placed).flatMap(([row, at]) =>
        at.kind === "file" && row.startsWith(group) ? [at.path] : [],
      ),
    /** Selects and shows one file, for a row the tree would open like a folder. */
    pick(row: string) {
      syncing.current = true;
      for (const path of tree.getSelectedPaths()) tree.getItem(path)?.deselect();
      tree.getItem(row)?.select();
      syncing.current = false;
    },
    /** Opens a group as soon as it is there. */
    expand: (row: string) => void expanded.add(row),
    query,
    setQuery,
    searching,
    finding,
    truncated,
    noMatches: searching && !matches.matchingPaths.length,
    ready: listings.has(""),
    empty: listings.get("")?.length === 0,
    pending: loading.size > 0,
    error: searchError || errors.values().next().value,
    dragging,
    follow,
    selected,
    collapse,
    toggleAll,
    hasFolders: directories.length > 0,
  };
}
