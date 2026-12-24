import { useEffect, useRef, useState } from "react";
import { useFileTree, useFileTreeSearch } from "@pierre/trees/react";
import type { GitStatus, GitStatusEntry, FileTreeVisibleRow } from "@pierre/trees";
import type { ExplorerEntry, Repo } from "../../../packages/protocol";
import { useWorkspace } from "../app/workspace";
import { W_PIERRE_ICONS } from "./icons";
import { PIERRE_TREE_UNSAFE_CSS } from "./theme";

export const treePath = (e: ExplorerEntry) => e.path + (e.directory ? "/" : "");
export const bare = (path: string) => path.replace(/\/$/, "");
export const parent = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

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
) {
  const ws = useWorkspace();
  const storage = "wcode.explorer." + root;
  const [expanded] = useState(() => new Set(restored(storage)));
  const [listings] = useState(() => new Map<string, ExplorerEntry[]>());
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
  const latest = useRef({ open, active, showHidden });
  const [folderChanges] = useState(() => new Map<string, GitStatus>());
  latest.current = { open, active, showHidden };
  const searching = Boolean(query.trim());
  const options = {
    paths: [],
    density: "compact",
    itemHeight: 26,
    initialExpansion: "closed",
    flattenEmptyDirectories: true,
    icons: W_PIERRE_ICONS,
    unsafeCSS: PIERRE_TREE_UNSAFE_CSS,
    dragAndDrop: { canDrop: () => false },
    search: false,
    fileTreeSearchMode: "hide-non-matches",
    getRowAttributes: (row: FileTreeVisibleRow) => ({
      "data-folder-change": folderChanges.get(row.path),
    }),
    onSelectionChange(paths: readonly string[]) {
      const path = paths.at(-1);
      if (syncing.current || dragging.current.length || !path || path.endsWith("/")) return;
      selected.current = latest.current.active === path ? "" : path;
      latest.current.open(path);
    },
  } as const;

  const { model } = useFileTree({
    ...options,
    onExpandedChange(path, isOpen) {
      if (isOpen) {
        expanded.add(path);
        void load(path, 16);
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
  useEffect(() => {
    folderChanges.clear();
    const statuses: GitStatusEntry[] = repo.changes.map(({ path, status }) => ({
      path,
      status: gitStatus(status),
    }));
    for (const { path, status } of statuses) {
      for (let dir = parent(path); dir; dir = parent(bare(dir))) {
        const old = folderChanges.get(dir);
        folderChanges.set(dir, old && old !== status ? "modified" : status);
      }
    }
    results.setGitStatus(statuses);
    const ignored: GitStatusEntry[] = [];
    for (const entries of listings.values())
      for (const e of entries) if (e.ignored) ignored.push({ path: treePath(e), status: "ignored" });
    model.setGitStatus([...statuses, ...ignored]);
  }, [repo]);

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
    const request = ws.call("explore", bare(dir))
      .then((listed) => {
        if (loading.get(dir) !== request || (dir && !model.getItem(dir))) return;
        // The tree keeps the first render's callbacks, so read the current choice.
        const entries = latest.current.showHidden
          ? listed
          : listed.filter((e) => !e.name.startsWith("."));
        const paths = entries.map(treePath);
        const current = new Set(paths);
        const previouslyIgnored: string[] = [];
        for (const previous of listings.get(dir) ?? []) {
          const path = treePath(previous);
          if (previous.ignored) previouslyIgnored.push(path);
          if (!previous.directory || current.has(path)) continue;
          for (const cache of [listings, loading, errors, expanded])
            for (const key of cache.keys()) if (key.startsWith(path)) cache.delete(key);
        }
        listings.set(dir, entries);
        errors.delete(dir);
        syncing.current = true;
        try {
          model.replaceChildren(dir || null, { paths });
          model.applyGitStatusPatch({
            remove: previouslyIgnored,
            set: entries.filter((e) => e.ignored).map((e) => ({ path: treePath(e), status: "ignored" })),
          });
          const opening = entries.filter(
            (e) =>
              e.directory && !e.ignored && (expandAll.current || (chain > 0 && entries.length === 1)),
          );
          for (const entry of opening) expanded.add(treePath(entry));
          if (opening.length || entries.some((e) => e.directory && expanded.has(treePath(e))))
            model.setExpandedPaths([...expanded]);
          for (const entry of entries) {
            const path = treePath(entry);
            if (entry.directory && expanded.has(path)) void load(path, Math.max(0, chain - 1));
          }
          if (follow.current && model.getItem(follow.current))
            model.scrollToPath(follow.current, { focus: false, offset: "center" });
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
  }, [revision, showHidden]);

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
      syncing.current = true;
      try {
        for (const path of model.getSelectedPaths()) model.getItem(path)?.deselect();
        const item = active && model.getItem(active);
        if (item) {
          item.select();
          model.focusPath(active);
          model.scrollToPath(active, { focus: false, offset: "center" });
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

  useEffect(() => {
    const value = query.trim();
    setSearchError("");
    setTruncated(false);
    setFinding(!!value);
    if (!value) return;
    let live = true;
    const timer = setTimeout(() => {
      void ws.call("findPaths", value, showHidden)
        .then(({ entries, truncated }) => {
          if (!live) return;
          const paths = new Set(entries.map(treePath));
          for (const items of listings.values()) for (const e of items) paths.add(treePath(e));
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
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, revision, showHidden]);

  const directories = [...listings.values()].flatMap((entries) =>
    entries.filter((e) => e.directory && !e.ignored).map(treePath),
  );
  const collapse =
    expandAll.current || (directories.length > 0 && directories.every((p) => expanded.has(p)));
  function toggleAll() {
    expandAll.current = !collapse;
    expanded.clear();
    if (!collapse) for (const path of directories) expanded.add(path);
    model.setExpandedPaths([...expanded]);
    if (!collapse) for (const path of directories) void load(path);
    remember();
  }

  return {
    tree,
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
