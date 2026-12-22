import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import {
  caret,
  detectEol,
  detectIndentation,
  head,
  lineAt,
  lineStarts,
  location,
  modelText,
  normalize,
  TextBuffer,
  type Selection,
  type ViewState,
} from "./model";
import { editKey, home, replace, type Change } from "./commands";
import { reloadSelection } from "./reload";
import { FindBar, findKeys, type FindOption } from "./find";
import { resolveGoTo, selectedCharacters, statusColumn, type Destination } from "./goto";
import {
  FindSession,
  findSeed,
  initialSearch,
  useMatches,
  type FindOptions,
  type Search,
} from "./search";
import { replaceMatches } from "./replacement";
import { selectionScope, useFindScope } from "./findScope";
import { FindSpace } from "./findSpace";
import { buffersOf } from "./bufferEdits";
import { positionBounds, Source } from "./source";
import { useLanguage, LanguageHint, projectChanged } from "./language/useLanguage";
import { query } from "./language/client";
import { selectionOccurrences, textOccurrences, wordAt, type Mark } from "./occurrences";
import "./editor.css";

export type { FindOptions, ViewState };
export { detectIndentation, FindSession };
export type EditorProps = {
  /** The root of the project or checkout that holds `path`. Paths are unique within one. */
  workspace?: string;
  path: string;
  value: string;
  onChange: (text: string) => void;
  onSave: () => void;
  onCursor: (line: number, column: number, selected: number) => void;
  theme: "dark" | "light" | "midnight";
  fontSize: number;
  wordWrap: boolean;
  viewId?: string;
  /** Supply a group-owned session if the editor unmounts while a file loads. */
  findSession?: FindSession;
  /** Read on file/group mount. Existing sibling groups keep their current options. */
  findOptions?: Partial<FindOptions>;
  /** Merge this single flag into workspace state without saving search text. */
  onFindOptionChange?: (key: keyof FindOptions, enabled: boolean) => void;
  onGoToLine?: (prompt: {
    resolve: (value: string) => Destination;
    preview: (value: string) => (() => void) | undefined;
    submit: (value: string) => void;
    cancel: () => void;
  }) => void;
  initialView?: ViewState;
  onViewChange?: (view: ViewState) => void;
  active?: boolean;
};
type Controller = {
  reveal: (line: number, column?: number, length?: number) => void;
  action: (id: string) => void;
};
let mounted: Controller | undefined;
/** Before the first editor mount the host only has the file's opening text. */
export function getEditorIndentation(path: string, initialValue: string, workspace?: string) {
  return buffersOf(workspace).get(path)?.indentation ?? detectIndentation(initialValue, path);
}
/** An open file keeps its line ending even after its last break is deleted. */
export function getEditorEol(path: string, initialValue: string, workspace?: string) {
  return buffersOf(workspace).get(path)?.eol ?? detectEol(initialValue);
}
export function closeFile(path: string, workspace?: string) {
  if (buffersOf(workspace).delete(path)) projectChanged();
}
/** A completed host read can leave the cached value and all editor props unchanged. */
export function confirmEditorRead(path: string, text: string, workspace?: string) {
  const buffer = buffersOf(workspace).get(path);
  if (buffer && buffer.value === text) buffer.confirmedReads++;
}
/** Lines and columns are 1-based. Length is in UTF-16 code units. */
export function revealLine(line: number, column = 1, length = 0) {
  mounted?.reveal(line, column, length);
}
export function runEditorAction(id: string) {
  mounted?.action(id);
}

export function Editor(props: EditorProps) {
  const session = useMemo(
    () => props.findSession ?? new FindSession(),
    [props.findSession, props.viewId],
  );
  return (
    <EditorView
      key={JSON.stringify([props.viewId, props.workspace, props.path])}
      {...props}
      session={session}
    />
  );
}

function read(input: HTMLTextAreaElement): Selection {
  return {
    start: input.selectionStart,
    end: input.selectionEnd,
    backward: input.selectionDirection === "backward",
  };
}
function EditorView(props: EditorProps & { session: FindSession }) {
  const { session } = props;
  const { path, value, viewId = "", active = true, fontSize, theme, wordWrap } = props;
  const buffers = buffersOf(props.workspace);
  const [buffer] = useState(() => {
    let model = buffers.get(path);
    if (!model) {
      model = new TextBuffer(value, path);
      buffers.set(path, model);
    }
    return model;
  });
  const [initial] = useState(
    () => buffer.viewFor(viewId, props.initialView) ?? { ...caret(0), top: 0, left: 0 },
  );
  const [text, setText] = useState(buffer.text);
  // Opening a cached tab can render the old snapshot before the host read
  // completes. Treat an untouched restored selection as dormant for that read.
  const [openingRead] = useState(() => buffer.confirmedReads);
  const restoring = useRef(buffer.views.has(viewId));
  const [selection, setSelection] = useState<Selection>(initial);
  const [findSpace] = useState(() => new FindSpace(session));
  const [viewport, setViewport] = useState({
    top: initial.top,
    left: initial.left,
    width: 0,
    scrollbar: 0,
    height: 0,
    inset: 0,
  });
  const [resume] = useState(() => session.paused && session.path === path && value === buffer.value);
  const [fileSearch] = useState(() => session.forFile(resume ? undefined : props.findOptions));
  const [search, setSearch] = useState<Search | null>(() => (session.visible ? fileSearch : null));
  const [focusOnOpen, setFocusOnOpen] = useState(false);
  useLayoutEffect(() => {
    session.path = path;
    session.paused = false;
    session.last = fileSearch;
  }, [session, path, fileSearch]);
  useLayoutEffect(() => {
    session.visible = !!search && search.mode !== "goto";
    if (search && search.mode !== "goto") session.last = search;
  }, [search, session]);
  const input = useRef<HTMLTextAreaElement>(null);
  const language = useLanguage(path, text, buffers, input);
  const { list, suggest, problems, hint } = language;
  const chord = useRef(false);
  function accept(word: string) {
    if (list) apply(replace(text, list, word));
    suggest(null);
  }
  const [tabFocus, setTabFocus] = useState(false);
  const { unit, tabSize } = buffer.indentation;
  const before = useRef<Selection>(initial);
  const sibling = useRef<Selection | null>(null);
  const callback = useRef(props);
  const lineHeight = Math.round(fontSize * 1.35);
  const starts = useMemo(() => lineStarts(text), [text]);
  const destination =
    search?.mode === "goto" ? resolveGoTo(search.query, { text, starts }, tabSize) : undefined;
  const { scope, setScope } = useFindScope(text, resume && search ? session.scope : undefined);
  useLayoutEffect(() => {
    session.scope = scope;
  }, [scope, session]);
  const { matches, preview, error, busy } = useMatches(text, search, scope);
  const [replacementError, setReplacementError] = useState<string>();
  const requestedStart = useRef<
    { text: string; offset: number } | { text: string; step: 1 | -1 } | null
  >(null);
  const [queue, setQueue] = useState<{
    search: Search;
    text: string;
    commands: ("one" | "all")[];
  } | null>(null);
  const isSelected = (m: Selection) => m.start === selection.start && m.end === selection.end;
  const index = matches.findIndex(isSelected);
  // The counter can show the preceding match while typing between hits. Only
  // an exact selection qualifies for a replacement.
  const counterIndex =
    index < 0
      ? matches.findLastIndex(
          (m) => m.start < selection.start || (!search?.regex && m.start === selection.start),
        )
      : index;
  type Reveal = "center" | "nearest" | "location" | null;
  const [pending, setPending] = useState<Reveal>(null);
  const [linePreview, setLinePreview] = useState<Selection>();
  const [focusedPart, setFocusedPart] = useState<"text" | "widget" | null>(null);
  const [words, setWords] = useState<Mark[]>([]);
  const shownWords = useRef(words);
  const edited = useRef(text);
  const within = search?.mode === "goto" ? null : focusedPart;
  // Like W Code: a word's occurrences show 50 ms after an explicit caret move, edits and
  // blur clear them, and a caret inside a highlighted occurrence keeps them.
  useEffect(() => {
    const typed = edited.current !== text;
    edited.current = text;
    const show = (marks: Mark[]) => setWords((shownWords.current = marks));
    if (typed || !within) return show([]);
    if (within === "widget") return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const pos = head(selection);
      const word = wordAt(text, selection.start, language.enabled);
      if (!word || word.start > selection.start || word.end < selection.end) return show([]);
      if (shownWords.current.some((m) => m.start <= pos && pos <= m.end)) return;
      show([]);
      if (!language.enabled) return show(textOccurrences(text, word));
      const reply = await query({ path, kind: "highlight", position: pos }, buffers, controller.signal);
      if (controller.signal.aborted || !reply?.highlights) return;
      show(
        reply.highlights.map(({ start, end, write }) => ({
          start,
          end,
          kind: write ? "we-word-strong" : "we-word",
        })),
      );
    }, 50);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [selection, text, within]);
  const find = search && search.mode !== "goto" ? search : session.last;
  const marks = useMemo(
    () => [
      ...words,
      ...(selection.start === selection.end
        ? []
        : selectionOccurrences(text, selection, { ...find, visible: find === search })),
    ],
    [words, text, selection, find, search],
  );

  function measure(delta = 0) {
    setViewport(findSpace.measure(input.current!, lineHeight, delta));
  }
  function sync() {
    sibling.current = null;
    const next = read(input.current!);
    if (next.start !== initial.start || next.end !== initial.end) restoring.current = false;
    before.current = next;
    setSelection((s) =>
      s.start === next.start && s.end === next.end && s.backward === next.backward ? s : next,
    );
  }
  function select(next: Selection, reveal: Reveal = "nearest") {
    input.current!.setSelectionRange(next.start, next.end, next.backward ? "backward" : "forward");
    sync();
    setPending(reveal);
  }
  function focus() {
    input.current!.focus({ preventScroll: true });
  }
  function show(next: Selection, notify: boolean) {
    const node = input.current!;
    if (node.value !== buffer.text) node.value = buffer.text;
    setText(buffer.text);
    select(next);
    if (notify) callback.current.onChange(buffer.value);
  }
  function apply(change: Change) {
    const s = read(input.current!);
    if (buffer.text === change.text) {
      select(change.selection);
      return;
    }
    buffer.change(change.text, s, change.selection, false, change.replacements);
    show(change.selection, true);
  }
  function history(redo = false) {
    const next = buffer.history(redo);
    if (next) show(next, true);
  }
  function dormant() {
    return (
      (restoring.current && openingRead === buffer.confirmedReads) ||
      getComputedStyle(input.current!).visibility === "hidden"
    );
  }

  useLayoutEffect(() => {
    const node = input.current!;
    if (active) focus();
    select(initial, null);
    // Install trailing scroll space before restoring offsets. On a short file
    // its vertical scrollbar changes the maximum horizontal scroll as well.
    if (initial.top || initial.left) findSpace.measure(node, lineHeight);
    node.scrollTop = initial.top;
    node.scrollLeft = initial.left;
    measure();
    const prepare = (e: InputEvent) => {
      before.current = read(node);
      if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
        e.preventDefault();
        history(e.inputType === "historyRedo");
      }
    };
    node.addEventListener("beforeinput", prepare);
    node.addEventListener("selectionchange", sync);
    const unsubscribe = buffer.observeEdits((next) => {
      const previous = sibling.current ?? read(node);
      sibling.current = buffer.lastReload
        ? reloadSelection(buffer.text, next, previous, dormant()).after
        : buffer.siblingSelection(previous);
    });
    return () => {
      unsubscribe();
      buffer.boundary();
      node.removeEventListener("beforeinput", prepare);
      node.removeEventListener("selectionchange", sync);
    };
  }, []);
  // An inline background covers only the font's content area. Pad the painted
  // selection to the full line height of each visual line.
  useLayoutEffect(() => {
    const root = input.current!.parentElement!;
    const code = root.querySelector(".we-code");
    if (!code) return;
    const probe = document.createElement("span");
    probe.textContent = "x";
    code.prepend(probe);
    const box = probe.getBoundingClientRect(),
      line = code.getBoundingClientRect().top;
    probe.remove();
    root.style.setProperty("--we-sel-top", box.top - line + "px");
    root.style.setProperty("--we-sel-bottom", line + lineHeight - box.bottom + "px");
  }, [lineHeight, fontSize]);
  // Restore the file's logical scroll above before applying a group widget.
  useLayoutEffect(() => {
    const node = input.current!;
    const widget = node.parentElement!.querySelector<HTMLElement>(".we-find");
    const layout = () => measure(findSpace.layout(node, widget, starts, !!search?.query));
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(node);
    observer.observe(node.parentElement!);
    if (widget) observer.observe(widget);
    return () => observer.disconnect();
  }, [search?.mode, error, replacementError, lineHeight]);
  useLayoutEffect(() => {
    const node = input.current!;
    const reloaded = buffer.receive(value, read(node), dormant);
    if (reloaded) show(reloaded, false);
    else if (text !== buffer.text || sibling.current) {
      // A sibling group edited this buffer. Keep the passive viewport where the reader left it.
      const { scrollTop, scrollLeft } = node;
      const next = sibling.current ?? read(node);
      node.value = buffer.text;
      setText(buffer.text);
      select(next, null);
      node.scrollTo(scrollLeft, scrollTop);
      measure();
    }
    if (reloaded || text !== buffer.text) restoring.current = false;
    callback.current = props;
  });
  useLayoutEffect(() => {
    const pos = head(selection);
    const row = lineAt(starts, pos);
    if (active)
      callback.current.onCursor(
        row + 1,
        statusColumn(text.slice(starts[row], pos), tabSize),
        selectedCharacters(text.slice(selection.start, selection.end), buffer.eol),
      );
  }, [selection, starts, active, text, tabSize, buffer]);
  useLayoutEffect(() => {
    // A view restored without Find must never inherit the temporary gap.
    if (linePreview) return;
    const view = { ...selection, top: Math.max(0, viewport.top), left: viewport.left };
    buffer.views.set(viewId, view);
    callback.current.onViewChange?.(view);
  }, [selection, viewport.top, viewport.left, linePreview]);

  // Native input handles scrolling while typing. Programmatic jumps also need to work
  // with a wrapped line, where a logical row can occupy several screen rows.
  useLayoutEffect(() => {
    if (!pending) return;
    const node = input.current!;
    const pos = head(linePreview ?? selection);
    const rect = positionBounds(node, starts, pos);
    if (!rect) {
      const row = lineAt(starts, pos);
      node.scrollTop = viewport.inset + row * lineHeight - node.clientHeight / 2;
      measure();
      if (node.clientHeight === 0 || node.scrollTop === viewport.top + viewport.inset) setPending(null);
      return;
    }
    const box = node.getBoundingClientRect();
    const y = rect.top - box.top;
    const x = rect.left - box.left;
    const outside = y < 0 || y + lineHeight > node.clientHeight;
    if (pending === "location") {
      // Center the painted line in the full editor height. WebView2
      // subtracts its horizontal scrollbar from clientHeight.
      const top = Math.round((node.scrollTop + y - viewport.inset) / lineHeight) * lineHeight;
      const center = Math.ceil((node.offsetHeight - lineHeight) / 2);
      const lastVisible = Math.max(0, node.clientHeight - lineHeight);
      node.scrollTop = viewport.inset + top - Math.max(0, Math.min(center, lastVisible));
    } else if (pending === "center" && (!search || search.mode === "goto" || outside))
      node.scrollTop += y - (node.clientHeight - lineHeight + viewport.inset) / 2;
    else if (outside) node.scrollTop += y < 0 ? y : y + lineHeight - node.clientHeight;
    if (!wordWrap && (x < 0 || x > node.clientWidth - 4)) node.scrollLeft += x - node.clientWidth / 2;
    setPending(null);
    measure();
  }, [pending, viewport, selection, starts, linePreview]);

  function open(mode: Search["mode"]) {
    if (mode === "goto" && props.onGoToLine) {
      const node = input.current!;
      // Character offsets include the model's CRLFs. A textarea always uses LF.
      const raw = modelText(text, buffer.eol);
      const source = { text: raw, starts: raw === text ? starts : lineStarts(raw) };
      const resolve = (value: string) => resolveGoTo(value, source, tabSize);
      const original = read(node);
      const { scrollTop, scrollLeft } = node;
      const destination = (value: string) => {
        const target = resolve(value).target;
        if (!target || input.current !== node || buffer.text !== text) return;
        return location(text, starts, target.line, target.column);
      };
      function cancel() {
        if (input.current !== node || buffer.text !== text) return;
        focus();
        select(original, null);
        node.scrollTo(scrollLeft, scrollTop);
        measure();
      }
      props.onGoToLine({
        cancel,
        resolve,
        preview(value) {
          const next = destination(value);
          if (!next) return;
          // A modal can restore the textarea's selection when focus returns.
          // Preview in the rendered layer only, leaving the input untouched.
          setLinePreview(next);
          setPending("location");
          // Like W Code, an invalid or empty value only drops the marker.
          // The view returns to its origin on cancel.
          return () => {
            setLinePreview(undefined);
            setPending(null);
          };
        },
        submit(value) {
          const next = destination(value);
          if (!next) return cancel();
          focus();
          select(next, "location");
        },
      });
      return;
    }
    setFocusOnOpen(true);
    if (mode === "goto") setScope();
    const query =
      mode === "goto"
        ? ""
        : findSeed(text, read(input.current!), mode === "find", session.last.regex) ||
          session.last.query;
    setReplacementError(undefined);
    requestedStart.current = null;
    setSearch(
      search && mode !== "goto" && search.mode !== "goto"
        ? { ...search, mode }
        : { ...(mode === "goto" ? initialSearch : session.last), mode, query },
    );
    if (search)
      input.current?.parentElement?.querySelector<HTMLInputElement>('[role="dialog"] input')?.select();
  }
  function dismiss() {
    requestedStart.current = null;
    setScope();
    setSearch(null);
    focus();
  }
  function move(step: number) {
    if (search?.mode === "goto") {
      if (!destination?.target) return;
      const { line, column } = destination.target;
      select(location(text, starts, line, column), "center");
      dismiss();
    } else if (matches.length) {
      const next =
        index >= 0
          ? (index + step + matches.length) % matches.length
          : step > 0
            ? matches.findIndex((m) => m.start >= selection.end)
            : matches.findLastIndex((m) => m.end <= selection.start);
      select(matches[next < 0 ? (step > 0 ? 0 : matches.length - 1) : next], "center");
    }
  }
  function updateSearch(next: Search) {
    setReplacementError(undefined);
    setSearch(next);
    if (
      next.mode === "goto" ||
      (next.query === search?.query &&
        next.regex === search.regex &&
        next.whole === search.whole &&
        next.matchCase === search.matchCase)
    )
      return;
    requestedStart.current = { text, offset: scope && !search?.query ? scope.start : selection.start };
  }
  function toggleFind(option: FindOption) {
    if (!search || search.mode === "goto") return;
    if (option !== "scope") {
      const enabled = !search[option];
      updateSearch({ ...search, [option]: enabled });
      props.onFindOptionChange?.(option, enabled);
      return;
    }
    const range = scope ? undefined : selectionScope(text, read(input.current!));
    if (!scope && !range) return;
    setQueue(null);
    setReplacementError(undefined);
    requestedStart.current = { text, offset: range?.start ?? selection.start };
    setScope(range);
  }
  // Capture once for the textarea, the Find and Replace fields, and their buttons.
  function findShortcut(e: KeyboardEvent) {
    if (
      search?.mode === "goto" ||
      e.ctrlKey ||
      e.metaKey ||
      e.nativeEvent.isComposing ||
      e.getModifierState("AltGraph")
    )
      return;
    if (!e.altKey && e.key === "F3") {
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? -1 : 1;
      if (search) move(step);
      else {
        const range = read(input.current!);
        const query = session.last.query || findSeed(text, range, true, session.last.regex);
        setFocusOnOpen(false);
        setReplacementError(undefined);
        // Wait for this file's matches, including asynchronous regex results.
        requestedStart.current = { text, step };
        setSearch({ ...session.last, mode: "find", query });
      }
      return;
    }
    if (!search || !e.altKey || e.shiftKey) return;
    const option = findKeys[e.key.toLowerCase()];
    if (!option) return;
    e.preventDefault();
    e.stopPropagation();
    toggleFind(option);
  }
  function substitute(all: boolean) {
    if (!search || (!busy && !matches.length)) return;
    setQueue((previous) => ({
      search,
      text,
      commands: [
        ...(previous?.search === search && previous.text === text ? previous.commands : []),
        all ? "all" : "one",
      ],
    }));
  }
  // Each edit invalidates all captures, including lookaround outside the splice.
  // Queue commands only. Resolve each against the worker result for its exact text.
  useLayoutEffect(() => {
    if (queue && (queue.search !== search || queue.text !== text || text !== buffer.text || !active)) {
      setQueue(null);
      return;
    }
    if (busy || text !== buffer.text) return;
    const start = requestedStart.current;
    requestedStart.current = null;
    let current = index;
    if (start?.text === text && matches.length) {
      if ("step" in start) {
        move(start.step);
        return;
      }
      current = Math.max(
        0,
        matches.findIndex((m) => m.start >= start.offset),
      );
      select(matches[current], "center");
    }
    if (!queue) return;
    setQueue(null);
    if (!matches.length) return;
    for (const [i, command] of queue.commands.entries()) {
      const all = command === "all";
      if (!all && current < 0) {
        current = Math.max(
          0,
          matches.findIndex((m) => m.start >= selection.end),
        );
        select(matches[current], "center");
        continue;
      }
      const match = matches[current];
      const change = replaceMatches(text, all ? matches : [match], queue.search);
      if (!change) {
        setReplacementError("Replacement too large. Narrow the search.");
        return;
      }
      setReplacementError(undefined);
      if (change.text === text) {
        if (!all) {
          current = (current + 1) % matches.length;
          select(matches[current], "center");
        }
        continue;
      }
      if (!all) {
        // Skip a lookahead that still matches at the original boundary.
        requestedStart.current = {
          text: change.text,
          offset: change.selection.end + Number(match.start === match.end),
        };
      }
      if (i + 1 < queue.commands.length)
        setQueue({ ...queue, text: change.text, commands: queue.commands.slice(i + 1) });
      apply(change);
      return;
    }
  }, [matches, busy, search, queue, text, active, scope]);
  function action(id: string) {
    if (id === "actions.find") open("find");
    else if (id === "editor.action.startFindReplaceAction") open("replace");
    else if (id === "editor.action.gotoLine") open("goto");
    else if (id === "toggleFindCaseSensitive") toggleFind("matchCase");
    else if (id === "toggleFindWholeWord") toggleFind("whole");
    else if (id === "toggleFindRegex") toggleFind("regex");
    else if (id === "toggleFindInSelection") toggleFind("scope");
    else if (id === "togglePreserveCase") toggleFind("preserveCase");
    else {
      focus();
      if (id === "undo" || id === "redo") history(id === "redo");
      else if (id === "editor.action.selectAll") input.current!.select();
    }
  }
  useLayoutEffect(() => {
    if (!active) return;
    const controller: Controller = {
      action,
      reveal(line, column, length) {
        dismiss();
        select(location(text, starts, line, column, length), "center");
      },
    };
    mounted = controller;
    return () => {
      if (mounted === controller) mounted = undefined;
    };
  });
  function keyboard(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.getModifierState("AltGraph") || (e.ctrlKey && e.altKey)) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = ctrl ? e.key.toLowerCase() : e.key;
    const s = read(e.currentTarget);
    if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
    const inspect = chord.current && ctrl && k === "i";
    chord.current = ctrl && !e.shiftKey && k === "k";
    if (inspect || chord.current) {
      e.preventDefault();
      if (inspect) {
        suggest(null);
        language.keyboardHint(head(s));
      }
      return;
    }
    if (k === "F8" && problems.length) {
      e.preventDefault();
      const problem = e.shiftKey
        ? (problems.findLast((p) => p.start < s.start) ?? problems.at(-1)!)
        : (problems.find((p) => p.start >= s.end) ?? problems[0]);
      suggest(null);
      select(problem, "center");
      language.keyboardHint(problem.start);
      return;
    }
    language.hide();
    if (ctrl && k === " ") {
      e.preventDefault();
      language.complete(text, s.end);
      return;
    }
    if (list) {
      const size = list.items.length;
      if (size && (k === "ArrowDown" || k === "ArrowUp")) {
        e.preventDefault();
        suggest({ ...list, index: (list.index + (k === "ArrowUp" ? -1 : 1) + size) % size });
        return;
      }
      if (size && (k === "Enter" || k === "Tab")) {
        e.preventDefault();
        accept(list.items[list.index]);
        return;
      }
      suggest(null);
      if (k === "Escape") {
        e.preventDefault();
        return;
      }
    }
    let command = "";
    if (ctrl && k === "s") {
      buffer.boundary();
      props.onSave();
    } else if (ctrl && (k === "z" || k === "y")) history(k === "y" || e.shiftKey);
    else if (ctrl && ["g", "f", "h"].includes(k))
      open(k === "g" ? "goto" : k === "h" ? "replace" : "find");
    else if (ctrl && k === "m") setTabFocus(!tabFocus);
    else if (ctrl && k === "/") command = "comment";
    else if (ctrl && k === "]") command = "indent";
    else if (ctrl && k === "[") command = "outdent";
    else if (ctrl && k === "enter") command = e.shiftKey ? "above" : "below";
    else if (ctrl && e.shiftKey && k === "k") command = "deleteLine";
    else if (ctrl && k === "d") {
      const start =
        s.start === s.end
          ? s.start - (text.slice(0, s.start).match(/[\w$]*$/)?.[0].length ?? 0)
          : s.start;
      const end =
        s.start === s.end ? s.end + (text.slice(s.end).match(/^[\w$]*/)?.[0].length ?? 0) : s.end;
      const next = s.start === s.end ? start : text.indexOf(text.slice(start, end), end);
      if (next >= 0) select({ start: next, end: next + end - start });
    } else if (e.altKey && (k === "ArrowUp" || k === "ArrowDown"))
      command = k === "ArrowUp" ? (e.shiftKey ? "copyUp" : "up") : e.shiftKey ? "copyDown" : "down";
    else if (ctrl || e.altKey) return;
    else if (k === "Escape" && search) dismiss();
    else if (k === "Home" && !wordWrap) select(home(text, s, e.shiftKey));
    else if (k === "Tab" && tabFocus) return;
    else if (k === "Tab" && e.shiftKey) command = "outdent";
    else if (k === "Tab" || k === "Enter" || k === "Backspace" || k.length === 1) command = k;
    else return;
    if (command) {
      const change = editKey(text, s, command, path, unit, tabSize);
      if (!change) return;
      apply(change);
    }
    e.preventDefault();
  }
  const row = lineAt(starts, selection.end);
  const x = text.slice(starts[row], selection.end).replaceAll("\t", " ".repeat(tabSize)).length;
  useLayoutEffect(() => {
    if (list)
      input.current?.parentElement
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest" });
  }, [list]);
  return (
    <div
      className="we-editor"
      onKeyDownCapture={(e) => {
        restoring.current = false;
        findShortcut(e);
      }}
      onPointerDownCapture={() => {
        restoring.current = false;
      }}
      onFocus={(e) => setFocusedPart(input.current?.contains(e.target) ? "text" : "widget")}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocusedPart(null);
      }}
      data-theme={theme}
      data-wrap={wordWrap}
      style={
        {
          fontSize,
          lineHeight: lineHeight + "px",
          tabSize,
          "--we-gutter":
            "round(nearest, " +
            Math.max(3, String(starts.length).length) +
            "ch + " +
            (lineHeight + 26) +
            "px, 1px)",
          "--we-tab": tabSize + "ch",
        } as CSSProperties
      }
    >
      <Source
        {...{ text, path, starts, ...viewport, lineHeight, tabSize, scope }}
        selection={selection}
        previewLine={linePreview && lineAt(starts, head(linePreview))}
        index={preview ? preview.findIndex(isSelected) : index}
        matches={preview ?? matches}
        problems={problems}
        marks={marks}
        wrap={wordWrap}
        selectLine={(line, extend) => {
          focus();
          const start = starts[line],
            end = starts[line + 1] ?? text.length;
          const anchor = extend ? (selection.backward ? selection.end : selection.start) : start;
          select({
            start: Math.min(start, anchor),
            end: Math.max(end, anchor),
            backward: start < anchor,
          });
        }}
      />
      <textarea
        ref={input}
        className="we-input"
        aria-label={"Code editor, " + path}
        aria-description="Use Ctrl+M to toggle Tab focus navigation."
        aria-keyshortcuts="Control+S Control+F Control+G Control+M Control+Space F3 Shift+F3 F8"
        aria-invalid={problems.length > 0}
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        autoComplete="off"
        wrap={wordWrap ? "soft" : "off"}
        defaultValue={text}
        onFocus={() => {
          requestedStart.current = null;
          setQueue(null);
        }}
        onBlur={() => {
          buffer.boundary();
          language.dismiss();
        }}
        onPointerDown={language.dismiss}
        onPointerMove={language.pointer}
        onPointerLeave={language.hide}
        onWheel={(e) => {
          if (!e.ctrlKey && findSpace.wheel(e.currentTarget, e.deltaY)) measure(e.deltaY);
        }}
        onScroll={(e) => {
          if (!language.keyboardActive.current) language.hide();
          // A jump from the last line to the top can bypass the intermediate
          // scroll events that would normally restore the full inset.
          const reachedTop = e.currentTarget.scrollTop === 0 && viewport.top > 0;
          measure(reachedTop ? -findSpace.height : 0);
        }}
        onSelect={sync}
        onKeyDown={keyboard}
        onInput={(e) => {
          const node = e.currentTarget;
          const next = read(node);
          buffer.change(
            normalize(node.value),
            before.current,
            next,
            (e.nativeEvent as InputEvent).inputType === "insertText",
          );
          setText(buffer.text);
          sync();
          if (
            (e.nativeEvent as InputEvent).inputType === "insertText" &&
            (language.enabled || (e.nativeEvent as InputEvent).data === ".") &&
            /[\w$\])]\.[\w$]*$/.test(buffer.text.slice(Math.max(0, next.end - 128), next.end))
          ) {
            language.complete(buffer.text, next.end);
          }
          props.onChange(buffer.value);
        }}
      />
      {hint && !list && !search && <LanguageHint hint={hint} height={viewport.height} />}
      {list && list.items.length > 0 && (
        <div
          className="we-suggest"
          role="listbox"
          aria-label={list.semantic ? "TypeScript suggestions" : "Word suggestions"}
          style={{
            left:
              "clamp(0px, calc(var(--we-gutter) + " + x + "ch - " + viewport.left + "px), 100% - 230px)",
            top: Math.max(0, Math.min(viewport.height - 166, (row + 1) * lineHeight - viewport.top)),
          }}
        >
          {list.items.map((word, i) => (
            <div
              key={word}
              role="option"
              aria-selected={list.index === i}
              onMouseDown={(e) => {
                e.preventDefault();
                accept(word);
              }}
            >
              {word}
            </div>
          ))}
        </div>
      )}
      {search && (
        <FindBar
          {...{ search, move, busy, focusOnOpen }}
          toggle={toggleFind}
          scoped={!!scope}
          canScope={selection.end - selection.start > Number(text[selection.end - 1] === "\n")}
          index={counterIndex}
          error={error ?? replacementError}
          destination={destination}
          update={updateSearch}
          close={dismiss}
          replace={substitute}
          count={matches.length}
        />
      )}
      <span className="we-status" role="status">
        {tabFocus ? "Tab moves focus" : "Tab indents"}
        {problems.length
          ? ". " +
            problems.length +
            (problems.length === 1 ? " problem" : " problems") +
            ". F8 for next problem. "
          : ""}
        {hint?.info}
        {hint?.problem?.message}
      </span>
    </div>
  );
}
