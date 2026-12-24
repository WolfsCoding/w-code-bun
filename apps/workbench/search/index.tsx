import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  ChevronRight,
  ChevronDown,
  CopyMinus,
  ListCollapse,
  Funnel,
  Replace,
  ReplaceAll,
  RefreshCw,
  X,
  Files,
  GitBranch,
  ListFilter,
  CaseSensitive,
  WholeWord,
  Regex,
  CaseUpper,
  Maximize,
  Minimize,
  FilePlus2,
  ListX,
  AlignLeft,
  ListTree,
} from "lucide-react";
import type { State, Repo, Info } from "../../../packages/protocol";
import type {
  SearchGroup,
  SearchLine,
  SearchOccurrence,
  SearchOptions,
  SearchResults,
} from "../../../packages/protocol/search";
import { withBufferMatches, type SearchBuffers } from "../../../packages/workspace/searchText";
import { useWorkspace } from "../app/workspace";
import { ConfirmDialog } from "../ui/dialogs";
import {
  DirtyFileError,
  occurrenceCount,
  previewMatches,
  replaceMatches,
  type ApplySearchEdits,
  type SearchTarget,
} from "./replace";
import "./search.css";

type Props = {
  state: State;
  info: Info;
  repo: Repo;
  applySearchEdits: ApplySearchEdits;
  buffers: SearchBuffers;
  visible: boolean;
  revision: number;
  refresh: () => void;
  searchRequest: { replace: boolean };
  open: (path: string, line?: number, column?: number, length?: number) => void;
  icon: ComponentType<{ path: string }>;
};

const defaults = { include: "", exclude: "", openOnly: false, changedOnly: false, useIgnore: true };

// Match identity excludes the surrounding preview. A new hit on a dismissed
// line remains actionable without restoring the other hits on that line.
function matchKey(row: SearchLine, hit: SearchOccurrence, source?: string) {
  const { column, length, start, end } = hit;
  const text =
    source === undefined
      ? row.text.slice(start - row.offset, end - row.offset)
      : source.slice(start, end);
  return JSON.stringify([row.line, column, length, text]);
}

function Toggle({
  title,
  active,
  onClick,
  children,
  disabled,
}: {
  title: string;
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      data-tip
      aria-label={title}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function Filters({
  value,
  set,
  changed,
  shown,
}: {
  value: typeof defaults;
  set: (filters: typeof defaults) => void;
  changed: boolean;
  /** Whether the search panel is on screen. */
  shown: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [expanded, expand] = useState(false);
  // Every thread keeps its own search panel mounted, so ids are per panel.
  const id = useId();
  const count = [
    value.include,
    value.exclude,
    value.openOnly,
    value.changedOnly,
    !value.useIgnore,
  ].filter(Boolean).length;
  function change(patch: Partial<typeof defaults>) {
    set({ ...value, ...patch });
  }
  return (
    <>
      <button
        className="search-filters"
        data-tip="Filters"
        aria-label={count ? "Filters (" + count + " active)" : "Filters"}
        aria-haspopup="dialog"
        aria-expanded={shown && expanded}
        popoverTarget={id}
      >
        <Funnel />
        <span>Filters</span>
        {count > 0 && <b>{count}</b>}
      </button>
      {/* Chromium crashes on a layout change while a hidden panel holds this popover. */}
      {shown && (
        <div
          ref={box}
          id={id}
          className="search-filter-menu"
          role="dialog"
          aria-label="File Filters"
          popover="auto"
          onToggle={(e) => {
            expand(e.newState === "open");
            if (e.newState === "open") input.current?.focus();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.target instanceof HTMLInputElement) box.current?.hidePopover();
          }}
        >
          <div className="row">
            <strong className="fill">File Filters</strong>
            <button
              onClick={() => {
                set(defaults);
                input.current?.focus();
              }}
            >
              Reset
            </button>
          </div>
          <div>
            <label htmlFor={id + "include"}>Files to include</label>
            <div className="search-field">
              <input
                id={id + "include"}
                ref={input}
                placeholder="e.g. *.ts, src/**/include"
                value={value.include}
                onChange={(e) => change({ include: e.target.value })}
              />
              <Toggle
                title="Search only in Open Editors"
                active={value.openOnly}
                onClick={() => change({ openOnly: !value.openOnly })}
              >
                <Files />
              </Toggle>
              <Toggle
                title="Search only in Changed Files (Source Control)"
                disabled={!changed && !value.changedOnly}
                active={value.changedOnly}
                onClick={() => change({ changedOnly: !value.changedOnly })}
              >
                <GitBranch />
              </Toggle>
            </div>
          </div>
          <div>
            <label htmlFor={id + "exclude"}>Files to exclude</label>
            <div className="search-field">
              <input
                id={id + "exclude"}
                placeholder="e.g. *.ts, src/**/exclude"
                value={value.exclude}
                onChange={(e) => change({ exclude: e.target.value })}
              />
              <Toggle
                title="Use Exclude Settings and Ignore Files"
                active={value.useIgnore}
                onClick={() => change({ useIgnore: !value.useIgnore })}
              >
                <ListFilter />
              </Toggle>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function Preview({ row, selected }: { row: SearchLine; selected?: number }) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const [index, { start, end, replacement }] of row.occurrences.entries()) {
    const from = start - row.offset;
    if (from > row.text.length) break;
    const to = end - row.offset;
    const text = row.text.slice(from, to);
    parts.push(row.text.slice(cursor, from));
    parts.push(
      replacement === undefined ? (
        <mark key={start} data-match={index} aria-current={index === selected || undefined}>
          {text || "▏"}
        </mark>
      ) : (
        <span key={start} data-match={index} aria-current={index === selected || undefined}>
          <del>{text || "▏"}</del>
          <ins>{replacement.replaceAll("\n", "↵")}</ins>
        </span>
      ),
    );
    cursor = to;
  }
  parts.push(row.text.slice(cursor));
  return (
    <code className="clip">
      {row.clipped ? "…" : ""}
      {parts}
    </code>
  );
}

function plural(n: number, word: string) {
  return n + " " + word + (n === 1 ? "" : "s");
}

export function SearchView({
  state,
  info,
  repo,
  applySearchEdits,
  buffers,
  visible,
  revision,
  refresh,
  searchRequest,
  open,
  icon: FileIcon,
}: Props) {
  const ws = useWorkspace();
  const input = useRef<HTMLTextAreaElement>(null);
  const replaceInput = useRef<HTMLTextAreaElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const latest = useRef({ buffers, applySearchEdits });
  latest.current = { buffers, applySearchEdits };
  const [options, setOptions] = useState<SearchOptions>({ query: "" });
  const [filters, setFilters] = useState(defaults);
  const [replacing, toggleReplace] = useState(false);
  const [replacement, setReplacement] = useState("");
  const [selection, select] = useState<{ path: string; version: string | null; start: number } | null>(
    null,
  );
  const [flat, list] = useState(false);
  const [maximized, maximize] = useState(false);
  const [collapsed, fold] = useState<string[]>([]);
  const [answer, setAnswer] = useState<{ key: string; result?: SearchResults; error?: string }>();
  const [dismissed, hide] = useState(new Map<string, Set<string>>());
  const [attempt, retry] = useState(0);
  const [busy, saving] = useState(false);
  const [message, notify] = useState("");
  const [targets, setTargets] = useState<SearchTarget[]>([]);
  const [error, warn] = useState<Error | null>(null);
  const tabs = new Set(state.threads.flatMap((t) => t.tabs));
  const bufferPaths = Object.keys(buffers).filter(
    (path) => buffers[path].text !== buffers[path].saved && tabs.has(path),
  );
  const paths = filters.changedOnly
    ? repo.changes.map((c) => c.path).filter((path) => !filters.openOnly || tabs.has(path))
    : filters.openOnly
      ? [...tabs]
      : undefined;
  const request: SearchOptions = {
    ...options,
    include: filters.include,
    exclude: filters.exclude,
    useIgnore: filters.useIgnore,
    paths,
    bufferPaths: bufferPaths.length ? bufferPaths : undefined,
    replace: replacing ? replacement : undefined,
  };
  const key = JSON.stringify([request, revision, attempt]);
  const hasQuery = !!options.query.trim();
  const pending = hasQuery && key !== answer?.key;
  // The host only sees paths. While a file remains dirty, typing updates its hits
  // locally without issuing another filesystem scan or serializing editor text.
  const disk = visible && hasQuery && !pending ? answer?.result : undefined;
  const local = useMemo(() => {
    if (!disk) return {};
    try {
      return { result: withBufferMatches(disk, request, buffers) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [disk, key, buffers]);
  const results = local.result;
  const groups = (results?.groups ?? [])
    .map((group) => {
      const hidden = dismissed.get(group.path);
      if (!hidden) return group;
      const source = group.version === null ? buffers[group.path].text : undefined;
      const lines = group.lines.flatMap((row) => {
        const occurrences = row.occurrences.filter((hit) => !hidden.has(matchKey(row, hit, source)));
        return occurrences.length ? [{ ...row, occurrences }] : [];
      });
      return { ...group, lines };
    })
    .filter((group) => group.lines.length);
  const matches = groups.flatMap((group) =>
    collapsed.includes(group.path)
      ? []
      : group.lines.flatMap((row) =>
          row.occurrences.map((match, index) => ({ group, row, match, index })),
        ),
  );
  // Replacement previews re-fetch the rows. Keep the chosen occurrence by source address.
  const position = selection
    ? Math.max(
        0,
        matches.findIndex(
          ({ group, match }) =>
            group.path === selection.path &&
            group.version === selection.version &&
            match.start === selection.start,
        ),
      )
    : 0;
  const current = matches[position];
  const count = occurrenceCount(groups);
  const invalid = hasQuery && !pending && (answer?.error ?? local.error);
  const truncated = results?.truncated;
  const blocked = busy || !groups.length || truncated;
  const allCollapsed = !!groups.length && matches.length === 0;

  useEffect(() => {
    if (searchRequest.replace) toggleReplace(true);
    const frame = requestAnimationFrame(() => {
      const field = searchRequest.replace && input.current?.value ? replaceInput.current : input.current;
      field?.focus();
      field?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [searchRequest]);

  useEffect(() => {
    if (!visible) return;
    if (!hasQuery) {
      setAnswer(undefined);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      ws.call("searchContents", request)
        .then((result) => {
          if (active) {
            setAnswer({ key, result });
            fold([]);
          }
        })
        .catch((e) => {
          if (active) setAnswer({ key, error: e.message });
        });
    }, 120);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, visible]);

  useEffect(() => {
    warn(null);
    notify("");
  }, [JSON.stringify(request), attempt]);

  useEffect(() => {
    select(null);
    hide(new Map());
  }, [options.query, options.caseSensitive, options.wholeWord, options.useRegex, filters, attempt]);

  function update(patch: Partial<SearchOptions>) {
    setOptions({ ...options, ...patch });
  }
  function choose(group: SearchGroup, row: SearchLine, index: number) {
    select({ path: group.path, version: group.version, start: row.occurrences[index].start });
  }
  function reveal(group: SearchGroup, row: SearchLine, index: number) {
    const match = row.occurrences[index];
    choose(group, row, index);
    maximize(false);
    open(group.path, row.line, match.column, match.length);
  }
  function reset() {
    setOptions({ query: "" });
    setReplacement("");
    toggleReplace(false);
    setFilters(defaults);
    input.current?.focus();
  }
  function move(delta: number) {
    if (!matches.length) return;
    const next = matches[(position + delta + matches.length) % matches.length];
    choose(next.group, next.row, next.index);
    requestAnimationFrame(() =>
      container.current?.querySelector(".search-line.selected")?.scrollIntoView({ block: "nearest" }),
    );
  }
  function toggle(path: string) {
    fold(collapsed.includes(path) ? collapsed.filter((p) => p !== path) : [...collapsed, path]);
    select(null);
  }
  function dismiss(group: SearchGroup, row?: SearchLine) {
    const source = group.version === null ? buffers[group.path].text : undefined;
    const hidden = new Set(dismissed.get(group.path));
    for (const line of row ? [row] : group.lines)
      for (const hit of line.occurrences) hidden.add(matchKey(line, hit, source));
    hide(new Map(dismissed).set(group.path, hidden));
    select(null);
  }
  function review(files: SearchGroup[]) {
    setTargets(previewMatches(files, buffers));
  }
  async function apply(files: SearchTarget[]) {
    if (busy) return;
    saving(true);
    warn(null);
    notify("");
    try {
      const changed = await replaceMatches(files, ws.call, {
        buffers: () => latest.current.buffers,
        apply: (edits) => latest.current.applySearchEdits(edits),
      });
      notify(
        changed
          ? "Replaced " +
              plural(occurrenceCount(files), "occurrence") +
              " across " +
              plural(changed, "file") +
              "."
          : "No files changed.",
      );
    } catch (e) {
      warn(e instanceof Error ? e : Error(String(e)));
    } finally {
      saving(false);
      if (files.some((file) => file.version !== null)) refresh();
    }
  }
  function one(group: SearchGroup, row: SearchLine) {
    const match = current?.row === row ? current.match : row.occurrences[0];
    void apply(previewMatches([{ ...group, lines: [{ ...row, occurrences: [match] }] }], buffers));
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (
      e.nativeEvent.isComposing ||
      targets.length ||
      (e.target as HTMLElement).closest(".search-filter-menu")
    )
      return;
    const key = e.key.toLowerCase();
    if (e.altKey && key === "c") update({ caseSensitive: !options.caseSensitive });
    else if (e.altKey && key === "w") update({ wholeWord: !options.wholeWord });
    else if (e.altKey && key === "r") update({ useRegex: !options.useRegex });
    else if (e.altKey && key === "p" && replacing) update({ preserveCase: !options.preserveCase });
    else if (key === "escape" && maximized) maximize(false);
    else if (key === "escape" && replacing) {
      toggleReplace(false);
      input.current?.focus();
    } else if (key === "escape") {
      input.current?.focus();
      input.current?.select();
    } else if (key === "f4") move(e.shiftKey ? -1 : 1);
    else if (key === "enter" && (e.ctrlKey || e.metaKey) && e.altKey && replacing && !blocked)
      review(groups);
    else if (e.target instanceof HTMLTextAreaElement) {
      if (e.shiftKey && (e.ctrlKey || e.metaKey) && e.code === "Digit1" && replacing && current && !busy)
        one(current.group, current.row);
      else if (key === "arrowdown") move(1);
      else if (key === "arrowup") move(-1);
      else if (key === "tab" && !e.shiftKey && replacing && e.target === input.current)
        replaceInput.current?.focus();
      else if (key === "tab" && e.shiftKey && e.target === replaceInput.current) input.current?.focus();
      else if (key === "enter" && (e.ctrlKey || e.metaKey) && !e.altKey) {
        e.target.setRangeText("\n", e.target.selectionStart, e.target.selectionEnd, "end");
        if (e.target === input.current) update({ query: e.target.value });
        else setReplacement(e.target.value);
      } else if (key === "enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        if (e.target === replaceInput.current) retry((i) => i + 1);
        else if (current && !busy) reveal(current.group, current.row, current.index);
      } else return;
    } else return;
    e.preventDefault();
  }
  return (
    <div
      ref={container}
      className={"project-search" + (maximized ? " search-maximized" : "")}
      onKeyDown={keys}
    >
      <div className="panel-title row">
        Search
        <span className="fill" />
        <button
          data-tip
          aria-label="Refresh search"
          disabled={busy || !hasQuery}
          onClick={() => {
            refresh();
            retry((i) => i + 1);
          }}
        >
          <RefreshCw />
        </button>
        <button
          data-tip
          aria-label="Clear Search Results"
          disabled={!hasQuery || busy}
          onClick={() => {
            update({ query: "" });
            setReplacement("");
            input.current?.focus();
          }}
        >
          <ListX />
        </button>
        <button data-tip aria-label="New Search" disabled={busy} onClick={reset}>
          <FilePlus2 />
        </button>
        <button
          data-tip
          aria-label={flat ? "View as Tree" : "View as List"}
          disabled={!groups.length}
          onClick={() => {
            list(!flat);
            fold([]);
            select(null);
          }}
        >
          {flat ? <ListTree /> : <AlignLeft />}
        </button>
        <button
          data-tip
          aria-label={allCollapsed ? "Expand All" : "Collapse All"}
          disabled={flat || !groups.length}
          onClick={() => {
            fold(allCollapsed ? [] : groups.map((g) => g.path));
            select(null);
          }}
        >
          {allCollapsed ? <ListCollapse /> : <CopyMinus />}
        </button>
        <i />
        <button
          data-tip
          aria-label={maximized ? "Restore Search" : "Maximize Search"}
          onClick={() => maximize(!maximized)}
        >
          {maximized ? <Minimize /> : <Maximize />}
        </button>
      </div>
      <div className="search-controls">
        <div className="search-field">
          <textarea
            ref={input}
            rows={1}
            placeholder="Search"
            aria-label={"Search in " + ws.name}
            spellCheck={false}
            value={options.query}
            onChange={(e) => update({ query: e.target.value })}
          />
          <Toggle
            title="Match case"
            active={!!options.caseSensitive}
            onClick={() => update({ caseSensitive: !options.caseSensitive })}
          >
            <CaseSensitive />
          </Toggle>
          <Toggle
            title="Match whole word"
            active={!!options.wholeWord}
            onClick={() => update({ wholeWord: !options.wholeWord })}
          >
            <WholeWord />
          </Toggle>
          <Toggle
            title="Use regular expression"
            active={!!options.useRegex}
            onClick={() => update({ useRegex: !options.useRegex })}
          >
            <Regex />
          </Toggle>
        </div>
        <button
          data-tip
          aria-label="Toggle Replace"
          aria-expanded={replacing}
          className="search-toggle"
          onClick={() => {
            toggleReplace(!replacing);
            requestAnimationFrame(() => (replacing ? input : replaceInput).current?.focus());
          }}
        >
          <Replace />
          <span>Replace</span>
        </button>
        <Filters value={filters} set={setFilters} changed={!!repo.changes.length} shown={visible} />
        {replacing && (
          <>
            <div className="search-field search-replacement">
              <textarea
                ref={replaceInput}
                rows={1}
                placeholder="Replace"
                aria-label="Replace"
                spellCheck={false}
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
              />
              <Toggle
                title="Preserve Case"
                active={!!options.preserveCase}
                onClick={() => update({ preserveCase: !options.preserveCase })}
              >
                <CaseUpper />
              </Toggle>
            </div>
            <button className="search-all" disabled={blocked} onClick={() => review(groups)}>
              Replace All
            </button>
          </>
        )}
      </div>
      <div role="status" className="search-status">
        {error && (
          <div role="alert">
            {error.message}
            {error instanceof DirtyFileError && (
              <button
                disabled={pending}
                onClick={() => {
                  const group = groups.find((g) => g.path === error.path);
                  if (group) {
                    if (current?.group === group) reveal(group, current.row, current.index);
                    else reveal(group, group.lines[0], 0);
                  } else {
                    maximize(false);
                    open(error.path);
                  }
                }}
              >
                Open {error.path}
              </button>
            )}
          </div>
        )}
        {message && <div>{message}</div>}
        {busy ? (
          "Replacing…"
        ) : !hasQuery ? null : pending ? (
          "Searching…"
        ) : invalid ? (
          <div role="alert">{invalid}</div>
        ) : !count ? (
          "No results found."
        ) : (
          <>
            {truncated ? count + "+ results" : plural(count, "result")} in{" "}
            {plural(groups.length, "file")}
            {truncated && <div>Narrow the search to see all matches and replace all.</div>}
          </>
        )}
      </div>
      <div className="scroll fill search-results">
        {groups.map((group) => {
          const { path, lines } = group;
          const split = path.lastIndexOf("/");
          const hidden = collapsed.includes(path);
          return (
            <section key={path}>
              {!flat && (
                <div className="search-group row">
                  <button
                    className="fill"
                    data-tip={path}
                    aria-expanded={!hidden}
                    onClick={() => toggle(path)}
                  >
                    {hidden ? <ChevronRight /> : <ChevronDown />}
                    <FileIcon path={path} />
                    <strong className="clip">{path.slice(split + 1)}</strong>
                    {group.version === null && (
                      <span data-tip aria-label="Unsaved changes">
                        ●
                      </span>
                    )}
                    <span className="clip">{path.slice(0, Math.max(0, split))}</span>
                    <b>{occurrenceCount([group])}</b>
                  </button>
                  {replacing && (
                    <button
                      className="search-action"
                      data-tip
                      aria-label="Replace All in File"
                      disabled={blocked}
                      onClick={() => review([group])}
                    >
                      <ReplaceAll />
                    </button>
                  )}
                  <button
                    className="search-action"
                    data-tip
                    aria-label="Dismiss file"
                    onClick={() => dismiss(group)}
                  >
                    <X />
                  </button>
                </div>
              )}
              {!hidden &&
                lines.map((row) => (
                  <div
                    key={row.line}
                    className={"row search-line" + (current?.row === row ? " selected" : "")}
                    onMouseMove={() => {
                      // Moving toward a Replace button must not change its target.
                      if (!replacing && current?.row !== row) choose(group, row, 0);
                    }}
                  >
                    <button
                      className="result fill"
                      disabled={busy}
                      data-tip={path + ":" + row.line + "  " + row.text}
                      onClick={({ target }) => {
                        const index =
                          target instanceof Element
                            ? target.closest<HTMLElement>("[data-match]")?.dataset.match
                            : undefined;
                        const selected = current?.row === row ? current.index : 0;
                        reveal(group, row, Number(index ?? selected));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Delete") dismiss(group, row);
                        else if (
                          e.shiftKey &&
                          (e.ctrlKey || e.metaKey) &&
                          e.code === "Digit1" &&
                          replacing
                        )
                          one(group, row);
                        else return;
                        e.preventDefault();
                      }}
                    >
                      <span className="clip">
                        {flat ? path + ":" : ""}
                        {row.line}
                      </span>
                      <Preview row={row} selected={current?.row === row ? current.index : undefined} />
                    </button>
                    {replacing && row.occurrences.length > 1 && current?.row === row && (
                      <button
                        className="search-next-match"
                        data-tip="Next occurrence on this line"
                        onClick={() => choose(group, row, (current.index + 1) % row.occurrences.length)}
                      >
                        {current.index + 1}/{row.occurrences.length}
                      </button>
                    )}
                    {replacing && (
                      <button
                        className="search-action"
                        data-tip
                        aria-label="Replace occurrence"
                        disabled={busy}
                        onClick={() => one(group, row)}
                      >
                        <Replace />
                      </button>
                    )}
                    <button
                      className="search-action"
                      data-tip
                      aria-label="Dismiss result"
                      onClick={() => dismiss(group, row)}
                    >
                      <X />
                    </button>
                  </div>
                ))}
            </section>
          );
        })}
      </div>
      {targets.length > 0 && (
        <ConfirmDialog
          close={() => review([])}
          dialog={{
            title: "Replace All",
            description:
              "Replace " +
              plural(occurrenceCount(targets), "occurrence") +
              " across " +
              plural(targets.length, "file") +
              (replacement ? " with “" + replacement + "”" : " with empty text") +
              "?",
            confirmLabel: "Replace",
            destructive: true,
            onConfirm: () => apply(targets),
          }}
        />
      )}
    </div>
  );
}
