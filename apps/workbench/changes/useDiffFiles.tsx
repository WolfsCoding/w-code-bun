import { useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ChevronsDownUp, ChevronsUpDown, FlaskConicalOff, FolderTree, Pilcrow } from "lucide-react";
import type { PreferencePatch, Preferences } from "../../../packages/preferences";
import { DiffTree, type TreeFile } from "./DiffTree";
import { isTestFile } from "./testFiles";

function useStored(key: string) {
  const [on, set] = useState(() => {
    try {
      return localStorage.getItem(key) === "true";
    } catch {
      return false;
    }
  });
  return [
    on,
    (next: boolean) => {
      set(next);
      try {
        localStorage.setItem(key, String(next));
      } catch {
        // Storage can be disabled. The choice then lasts as long as the view.
      }
    },
  ] as const;
}

/**
 * Which files of a diff show and which are folded, with the buttons and the tree for it.
 * `startsFolded` answers for a file nobody folded or unfolded by hand.
 */
export function useDiffFiles<File extends TreeFile>(
  list: RefObject<HTMLElement | null>,
  files: File[],
  startsFolded: (path: string) => boolean,
  { hideWhitespace }: Pick<Preferences, "hideWhitespace">,
  save: (patch: PreferencePatch) => void,
  /** A file to show even if it is a test, because someone asked for it. */
  wanted?: string,
) {
  const [hideTests, setHideTests] = useStored("wcode.diff.hideTests");
  const [treeOpen, showTree] = useStored("wcode.diff.tree");
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  // It also holds for files that load later.
  const [allFolded, foldAll] = useState<boolean>();
  const tests = files.filter((file) => file.path !== wanted && isTestFile(file.path));
  const shown = hideTests ? files.filter((file) => !tests.includes(file)) : files;
  const folded = (path: string) => folds[path] ?? allFolded ?? startsFolded(path);
  const fold = (path: string, value: boolean) => setFolds((old) => ({ ...old, [path]: value }));
  const everyFolded = shown.length > 0 && shown.every((file) => folded(file.path));
  function toggleAll() {
    // Hidden files keep their state, so showing them again brings no surprise.
    const hidden = files.filter((file) => !shown.includes(file));
    setFolds(Object.fromEntries(hidden.map(({ path }) => [path, folded(path)])));
    foldAll(!everyFolded);
  }
  function reveal(path: string) {
    if (folded(path)) flushSync(() => fold(path, false));
    list.current?.querySelector(`[data-path="${CSS.escape(path)}"]`)?.scrollIntoView();
  }
  const testCount = tests.length + (tests.length === 1 ? " test file" : " test files");
  const tools = (
    <>
      <button
        aria-pressed={hideWhitespace}
        data-tip
        aria-label="Hide whitespace changes"
        onClick={() => save({ hideWhitespace: !hideWhitespace })}
      >
        <Pilcrow />
      </button>
      {shown.length > 0 && (
        <button
          data-tip
          aria-label={everyFolded ? "Expand all files" : "Collapse all files"}
          onClick={toggleAll}
        >
          {everyFolded ? <ChevronsUpDown /> : <ChevronsDownUp />}
        </button>
      )}
      {tests.length > 0 && (
        <button
          aria-pressed={hideTests}
          data-tip={hideTests ? testCount + " hidden" : "Hide test files"}
          aria-label="Hide test files"
          onClick={() => setHideTests(!hideTests)}
        >
          <FlaskConicalOff />
        </button>
      )}
      {files.length > 0 && (
        <button
          aria-pressed={treeOpen}
          data-tip={treeOpen ? "Hide file tree" : "Show file tree"}
          aria-label="File tree"
          onClick={() => showTree(!treeOpen)}
        >
          <FolderTree />
        </button>
      )}
    </>
  );
  const tree = treeOpen && shown.length > 0 && <DiffTree files={shown} open={reveal} />;
  const onlyTests: ReactNode = files.length > 0 && !shown.length && (
    <p className="muted">
      {testCount} hidden.{" "}
      <button className="diff-show-tests" onClick={() => setHideTests(false)}>
        Show test files
      </button>
    </p>
  );
  return { shown, folded, fold, reveal, tools, tree, onlyTests };
}
