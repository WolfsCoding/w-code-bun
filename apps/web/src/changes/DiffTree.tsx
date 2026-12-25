import { useEffect, useRef, type CSSProperties } from "react";
import { FileTree, useFileTree } from "@pierre/trees/react";
import type { FileTreeVisibleRow, GitStatus } from "@pierre/trees";
import { fileIcon, folderIcon } from "../explorer/icons";
import { bare } from "../explorer/paths";
import {
  PIERRE_TREE_ICONS,
  PIERRE_TREE_UNSAFE_CSS,
  pierreTreeStyle,
  titleClippedPierreTreeRow,
} from "../explorer/theme";

export type TreeFile = { path: string; status?: string };
const statuses: Record<string, GitStatus> = {
  A: "added",
  C: "added",
  "?": "untracked",
  D: "deleted",
  R: "renamed",
};
const ROW = 26;
// The app's own color scheme applies, so the tree needs no theme.
const style = { ...pierreTreeStyle("dark"), colorScheme: "inherit" };

function foldersOf(paths: string[]) {
  const folders = new Set<string>();
  for (const path of paths)
    for (let end = path.indexOf("/"); end >= 0; end = path.indexOf("/", end + 1))
      folders.add(path.slice(0, end + 1));
  return folders;
}

/** The changed files as a tree. A click brings the file into view. */
export function DiffTree({ files, open }: { files: TreeFile[]; open: (path: string) => void }) {
  const { model } = useFileTree({
    paths: [],
    density: "compact",
    itemHeight: ROW,
    initialExpansion: "open",
    flattenEmptyDirectories: true,
    icons: PIERRE_TREE_ICONS,
    unsafeCSS: PIERRE_TREE_UNSAFE_CSS,
    getRowAttributes: ({ kind, path, isExpanded }: FileTreeVisibleRow) => ({
      "data-file-icon": kind === "file" ? fileIcon(path) : folderIcon(bare(path), isExpanded),
    }),
    search: false,
  });
  const known = useRef(new Set<string>());
  const listed = JSON.stringify(files.map(({ path, status }) => [path, status]));
  useEffect(() => {
    const folders = foldersOf(files.map((file) => file.path));
    // The tree cannot hold a file that a folder of the same name replaced.
    const placed = files.filter((file) => !folders.has(file.path + "/"));
    const folded = [...known.current].filter((path) => {
      const item = model.getItem(path);
      return item && "isExpanded" in item && !item.isExpanded();
    });
    model.resetPaths(placed.map((file) => file.path));
    for (const path of folded) {
      const item = model.getItem(path);
      if (item && "collapse" in item) item.collapse();
    }
    known.current = folders;
    model.setGitStatus(
      placed.flatMap(({ path, status }) =>
        status ? [{ path, status: statuses[status] ?? "modified" }] : [],
      ),
    );
  }, [model, listed]);
  // Where the tree does not fill its pane, it is as tall as its rows.
  const rows = files.length + foldersOf(files.map((file) => file.path)).size;
  return (
    <FileTree
      model={model}
      aria-label="Changed files"
      className="diff-tree"
      style={{ ...style, "--tree-height": rows * ROW + 12 + "px" } as CSSProperties}
      onPointerOver={titleClippedPierreTreeRow}
      onClick={(event) => {
        // Its rows are in a shadow root. The keyboard clicks them too.
        const row = event.nativeEvent
          .composedPath()
          .find((node) => node instanceof HTMLElement && node.hasAttribute("data-item-path"));
        const path = (row as HTMLElement | undefined)?.dataset.itemPath;
        if (path && !path.endsWith("/")) open(path);
      }}
    />
  );
}
