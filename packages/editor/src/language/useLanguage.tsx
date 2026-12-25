import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { commandOf } from "@w-code/preferences/keys";
import { replace, type Change } from "../commands";
import { suggestions } from "../completion";
import { applyEdits } from "../edits";
import { caret, lineStarts, location, unchangedEdges, type Selection, type TextBuffer } from "../model";
import type { Mark } from "../occurrences";
import { offsetAt } from "../source";
import { fuzzy } from "./fuzzy";
import type {
  Completion,
  CompletionDetail,
  Doc,
  FileEdits,
  Fix,
  Hover,
  Problem,
  Rename,
  SignatureHelp,
  TextEdit,
} from "./protocol";
import { onProjectChange, projectChanged, serviceOf } from "./services";
import { Fixes, NameField, Popup, Quick, Signature, Suggestions, type Row } from "./widgets";
import "./language.css";

export type Editing = {
  input: RefObject<HTMLTextAreaElement | null>;
  buffer: TextBuffer;
  apply: (change: Change) => void;
  select: (selection: Selection, reveal: "center") => void;
  open: (path: string, line: number, column: number, length: number) => void;
  /** Changes other files. Answers undefined when the editor's owner cannot do that. */
  edit: (files: FileEdits[]) => Promise<boolean> | undefined;
};

// The items a service sent for the word at `start`. They stay good while only that word changes.
type Session = {
  before: string;
  start: number;
  position: number;
  items: Completion[];
  incomplete: boolean;
};
type Shown = { start: number; problems: Problem[]; value?: Hover; keyboard: boolean; end: number };
type Menu = { at: number; text: string; items: Fix[]; index: number };

// What was typed of the session's word, if nothing else in the text changed since it began.
function typedIn({ before, start, position }: Session, text: string, at: number) {
  if (at < start || text.length - at !== before.length - position) return;
  if (!text.startsWith(before.slice(0, start)) || !text.endsWith(before.slice(position))) return;
  const typed = text.slice(start, at);
  return /\s/.test(typed) ? undefined : typed;
}
function rowsOf(session: Session, text: string, at: number, typed: string) {
  const rows: Row[] = [];
  for (const item of session.items) {
    const from = item.range?.start ?? session.start;
    const match = fuzzy(
      from === session.start ? typed : text.slice(from, at),
      item.filter ?? item.label,
    );
    if (!match) continue;
    rows.push({
      item,
      from,
      to: at + Math.max(0, (item.range?.end ?? 0) - session.position),
      score: match.score,
      marks: item.filter === undefined ? match.marks : (fuzzy(typed, item.label)?.marks ?? []),
    });
  }
  const order = ({ item }: Row) => item.sort ?? item.label;
  rows.sort((a, b) => b.score - a.score || (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
  // Offering only the word that is already there would make Enter do nothing.
  const [only] = rows;
  if (rows.length === 1 && !only.item.detail && text.slice(only.from, only.to) === only.item.label)
    return [];
  return rows;
}

// Problems keep their place while the text around them changes. One that was typed into is gone.
function moved(problems: Problem[], before: string, after: string) {
  if (!problems.length) return problems;
  const { at, suffix } = unchangedEdges(before, after);
  const end = before.length - suffix;
  const delta = after.length - before.length;
  return problems.flatMap((problem) =>
    problem.end <= at
      ? [problem]
      : problem.start >= end
        ? [{ ...problem, start: problem.start + delta, end: problem.end + delta }]
        : [],
  );
}
const look = ({ severity, unused, deprecated }: Problem) =>
  unused
    ? "we-unused"
    : deprecated
      ? "we-deprecated"
      : severity === "error"
        ? "we-problem"
        : "we-problem we-" + severity;

export function useLanguage(
  doc: Doc,
  text: string,
  selection: Selection,
  starts: number[],
  editing: Editing,
) {
  const { input, buffer } = editing;
  const service = serviceOf(doc.path, text);
  const id = useId();
  const selected = (): Selection => {
    const node = input.current!;
    return {
      start: node.selectionStart,
      end: node.selectionEnd,
      backward: node.selectionDirection === "backward",
    };
  };

  const [checked, setChecked] = useState<{ text: string; problems: Problem[] }>({
    text,
    problems: [],
  });
  let { problems } = checked;
  if (checked.text !== text) {
    problems = moved(problems, checked.text, text);
    setChecked({ text, problems });
  }
  useEffect(() => {
    if (!service?.check) {
      setChecked((current) => (current.problems.length ? { ...current, problems: [] } : current));
      return;
    }
    let timeout: number | undefined;
    let running: AbortController | undefined;
    // Every edit aborts the check before it, so an answer always belongs to the current text.
    function schedule() {
      running?.abort();
      const controller = (running = new AbortController());
      window.clearTimeout(timeout);
      timeout = window.setTimeout(async () => {
        const found = await service?.check?.(doc, controller.signal);
        if (!controller.signal.aborted && found)
          setChecked((current) => ({ ...current, problems: found }));
      }, 450);
    }
    schedule();
    const remove = onProjectChange(schedule);
    return () => {
      remove();
      window.clearTimeout(timeout);
      running?.abort();
    };
  }, [service, doc]);
  const marks = useMemo<Mark[]>(
    () => problems.map((problem) => ({ start: problem.start, end: problem.end, kind: look(problem) })),
    [problems],
  );

  const [hover, setHover] = useState<Shown | null>(null);
  // A note about a change it comes with names the text it is for, and outlives that change.
  const [note, setNote] = useState<{ at: number; message: string; text?: string } | null>(null);
  const shown = useRef(hover);
  const hovering = useRef<AbortController | null>(null);
  const timer = useRef<number | undefined>(undefined);
  function show(next: Shown | null) {
    shown.current = next;
    setHover(next);
  }
  function hide(changed?: string) {
    window.clearTimeout(timer.current);
    hovering.current?.abort();
    hovering.current = null;
    show(null);
    setNote((note) => (changed !== undefined && note?.text === changed ? note : null));
  }
  function inspect(position: number, keyboard: boolean) {
    hovering.current?.abort();
    const controller = (hovering.current = new AbortController());
    const found = problems.filter((p) => position >= p.start && position < p.end);
    const about = (value?: Hover): Shown => ({
      start: value?.start ?? Math.max(...found.map((p) => p.start)),
      end: value?.end ?? Math.min(...found.map((p) => p.end)),
      problems: found,
      value,
      keyboard,
    });
    show(found.length ? about() : null);
    void service?.hover?.(doc, position, controller.signal).then((value) => {
      if (!controller.signal.aborted && (value?.signature || value?.documentation)) show(about(value));
    });
  }
  function pointer(event: PointerEvent<HTMLTextAreaElement>) {
    if (!service || event.buttons || rows || menu) return;
    const { clientX, clientY } = event;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const node = input.current;
      const position = node ? offsetAt(node, starts, clientX, clientY) : undefined;
      const current = shown.current;
      if (position === undefined) hide();
      else if (!current || current.keyboard || position < current.start || position >= current.end)
        inspect(position, false);
    }, 320);
  }
  // The pointer may be on its way into the popup, which keeps it open.
  function leave() {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!shown.current?.keyboard) hide();
    }, 200);
  }
  useLayoutEffect(() => {
    if (service) projectChanged();
    hide(text);
    return () => {
      window.clearTimeout(timer.current);
      hovering.current?.abort();
    };
  }, [text, service]);

  const [session, setSession] = useState<Session | null>(null);
  const [pick, setPick] = useState({ typed: "", index: 0 });
  const asking = useRef<{ controller: AbortController; start: number } | null>(null);
  const view = useMemo(() => {
    if (!session || selection.start !== selection.end) return;
    const typed = typedIn(session, text, selection.end);
    if (typed !== undefined) return { typed, rows: rowsOf(session, text, selection.end, typed) };
  }, [session, text, selection.start, selection.end]);
  const rows = view?.rows.length ? view.rows : undefined;
  const index = rows && pick.typed === view?.typed ? Math.min(pick.index, rows.length - 1) : 0;
  const item = rows?.[index].item;

  const [detail, setDetail] = useState<{ item: Completion; value: CompletionDetail } | null>(null);
  const resolving = useRef<{
    item: Completion;
    promise: Promise<CompletionDetail | undefined>;
    keep: boolean;
  } | null>(null);
  useEffect(() => {
    if (!item || item.data === undefined || !service?.resolve) return;
    const controller = new AbortController();
    const promise = service.resolve(doc, input.current!.selectionEnd, item, controller.signal);
    const mine = (resolving.current = { item, promise, keep: false });
    void promise.then((value) => {
      if (!controller.signal.aborted && value) setDetail({ item, value });
    });
    return () => {
      // An accepted item still wants the import that comes with it.
      if (!mine.keep) controller.abort();
    };
  }, [item, service, doc]);

  function close() {
    asking.current?.controller.abort();
    asking.current = null;
    setSession(null);
  }
  function complete(trigger?: string, explicit = false) {
    const node = input.current!;
    const position = node.selectionEnd;
    const before = buffer.text;
    const start = position - before.slice(0, position).match(/[\w$]*$/)![0].length;
    asking.current?.controller.abort();
    asking.current = null;
    const words = () =>
      suggestions(doc.buffers.values(), before, position).items.map((label): Completion => ({
        label,
        kind: "word",
      }));
    const open = (items: Completion[], incomplete = false) => {
      const next = { before, start, position, items, incomplete };
      setSession(items.length ? next : null);
      return next;
    };
    if (!service?.complete) return void open(words());
    const controller = new AbortController();
    asking.current = { controller, start };
    void service.complete(doc, position, trigger, controller.signal).then((list) => {
      if (controller.signal.aborted) return;
      asking.current = null;
      if (!list?.items.length) return void open(explicit ? words() : []);
      const next = open(list.items, list.incomplete);
      // More was typed while the answer was on its way, and it may match items that were cut.
      if (
        list.incomplete &&
        buffer.text !== before &&
        typedIn(next, buffer.text, node.selectionEnd) !== undefined
      )
        complete();
    });
  }
  function accept({ item, from, to }: Row) {
    if (!session) return;
    const before = buffer.text;
    const body = item.insert ?? item.label;
    // What else an item brings, such as its import, lies before the word, where typing
    // since the answer has moved nothing.
    const limit = Math.min(from, session.start);
    const extra = (edits?: TextEdit[]) => edits?.filter((edit) => edit.end <= limit) ?? [];
    const known = detail?.item === item ? detail.value : undefined;
    const pending = !known && resolving.current?.item === item ? resolving.current : undefined;
    if (pending) pending.keep = true;
    const change = applyEdits(
      before,
      [...extra(known?.edits), { start: from, end: to, text: body }],
      caret(to),
    );
    close();
    if (!change) return;
    if (item.caret !== undefined)
      change.selection = caret(change.selection.end - (body.length - item.caret));
    editing.apply(change);
    if (item.retrigger) complete();
    void pending?.promise.then((value) => {
      const edits = extra(value?.edits);
      const now = buffer.text;
      if (!edits.length || now.slice(0, limit) !== before.slice(0, limit)) return;
      const next = applyEdits(now, edits, selected());
      if (next) editing.apply(next);
    });
  }
  /** After one character was typed at the caret. */
  function typed(char: string) {
    const at = input.current!.selectionEnd;
    const now = buffer.text;
    const word = /[\w$]/.test(char);
    if (!service) {
      // Without a service, words of the open files complete a member on request.
      if (char === "." && /[\w$\])]\.$/.test(now.slice(Math.max(0, at - 2), at))) complete();
      else if (!word) close();
      return;
    }
    if (service.closeTagTriggers?.includes(char)) void closeTag(at);
    if (service.signatureTriggers?.includes(char)) setHelping(true);
    if (service.completionTriggers?.includes(char)) return complete(char);
    const name = now.slice(0, at).match(/[\w$]*$/)![0];
    if (!word || /^\d/.test(name)) return close();
    if (asking.current?.start === at - name.length) return;
    if (session && !session.incomplete && typedIn(session, now, at) !== undefined) return;
    complete();
  }
  /** After a character left of the caret was deleted. */
  function erased() {
    if (!session) return;
    if (typedIn(session, buffer.text, input.current!.selectionEnd) === undefined) close();
    else if (session.incomplete) complete();
  }

  const [helping, setHelping] = useState(false);
  const [help, setHelp] = useState<SignatureHelp | null>(null);
  useEffect(() => {
    if (!helping || !service?.signature) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      const value = await service.signature?.(doc, selection.end, undefined, controller.signal);
      if (controller.signal.aborted) return;
      setHelp(value ?? null);
      if (!value) setHelping(false);
    }, 40);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [helping, service, doc, text, selection.end]);

  const acting = useRef<AbortController | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [renaming, setRenaming] = useState<(Rename & { text: string }) | null>(null);
  // One command asks at a time. Its answer is dropped when the text changed meanwhile.
  async function ask<T>(
    at: number,
    request: (signal: AbortSignal) => Promise<T | undefined> | undefined,
  ) {
    acting.current?.abort();
    const controller = (acting.current = new AbortController());
    const before = buffer.text;
    const waiting = { at, message: "Loading…" };
    const slow = window.setTimeout(() => setNote(waiting), 500);
    const value = await request(controller.signal);
    window.clearTimeout(slow);
    setNote((current) => (current === waiting ? null : current));
    if (!controller.signal.aborted && buffer.text === before) return { value };
  }
  async function closeTag(at: number) {
    const before = buffer.text;
    const tag = await service?.closeTag?.(doc, at, new AbortController().signal);
    if (tag && buffer.text === before && input.current?.selectionEnd === at)
      editing.apply(replace(before, caret(at), tag, caret(at)));
  }
  async function definition(at = input.current!.selectionEnd) {
    if (!service?.definition) return;
    const reply = await ask(at, (signal) => service.definition?.(doc, at, signal));
    if (!reply) return;
    const target = reply.value?.[0];
    if (!target) return setNote({ at, message: "No definition found" });
    if (target.path === null) return setNote({ at, message: "Defined outside the workspace" });
    const { path, line, column, length } = target;
    if (path !== doc.path) return editing.open(path, line, column, length);
    editing.select(location(buffer.text, lineStarts(buffer.text), line, column, length), "center");
  }
  async function format() {
    if (!service?.format) return;
    const { tabSize, unit } = buffer.indentation;
    const reply = await ask(input.current!.selectionEnd, (signal) =>
      service.format?.(doc, { tabSize, spaces: unit !== "\t" }, signal),
    );
    const change = reply?.value?.length && applyEdits(buffer.text, reply.value, selected());
    if (change) editing.apply(change);
  }
  async function fixes() {
    if (!service?.fixes) return;
    const s = selected();
    // A caret stands for the problem it is in.
    const { start, end } =
      (s.start === s.end && problems.find((p) => p.start <= s.start && s.start <= p.end)) || s;
    const reply = await ask(s.end, (signal) => service.fixes?.(doc, { start, end }, signal));
    if (!reply) return;
    if (!reply.value?.length) return setNote({ at: s.end, message: "No quick fixes here" });
    setMenu({ at: start, text: buffer.text, items: reply.value, index: 0 });
  }
  function fix(item: Fix) {
    setMenu(null);
    const change = menu && buffer.text === menu.text && applyEdits(menu.text, item.edits, selected());
    if (change) editing.apply(change);
  }
  async function rename() {
    if (!service?.renameAt) return;
    const at = input.current!.selectionEnd;
    const reply = await ask(at, (signal) => service.renameAt?.(doc, at, signal));
    if (!reply) return;
    if (!reply.value) return setNote({ at, message: "This cannot be renamed" });
    setRenaming({ ...reply.value, text: buffer.text });
  }
  function stopRenaming(focus: boolean) {
    setRenaming(null);
    if (focus) input.current?.focus({ preventScroll: true });
  }
  async function renameTo(name: string) {
    const target = renaming;
    stopRenaming(true);
    if (!target || !name || name === target.name || buffer.text !== target.text) return;
    const { start } = target;
    const reply = await ask(start, (signal) => service?.rename?.(doc, start, name, signal));
    if (!reply) return;
    const failed = (message: string) => setNote({ at: start, message, text: buffer.text });
    if (!reply.value) return failed("This cannot be renamed");
    // This file changes at once, while it is still the text the answer was made for.
    const mine = reply.value.find((file) => file.path === doc.path);
    const selection = selected();
    const change = mine && applyEdits(target.text, mine.edits, selection);
    if (change) editing.apply(change);
    const others = reply.value.filter((file) => file.path !== doc.path);
    if (!others.length || (await editing.edit(others))) return;
    // The owner left the other files as they were, so this one takes the old name back. Text
    // that changed again in the meantime is left to its undo history.
    let moved = 0;
    const back = mine?.edits
      .toSorted((a, b) => a.start - b.start)
      .map(({ start, end, text, expect }) => {
        const at = start + moved;
        moved += text.length - (end - start);
        return { start: at, end: at + text.length, text: expect };
      });
    const undo =
      change && back && input.current && buffer.text === change.text
        ? applyEdits(change.text, back, selection)
        : undefined;
    if (undo) editing.apply({ ...undo, selection });
    failed(
      "Could not rename in " +
        others.length +
        " other files" +
        (change && !undo ? ". Undo to take the old name back here." : ", so nothing was renamed"),
    );
  }

  function dismiss() {
    hide();
    close();
    acting.current?.abort();
    setMenu(null);
    setHelping(false);
    setHelp(null);
  }
  /** Returns true for a key that the popups used up. */
  function key(e: KeyboardEvent<HTMLTextAreaElement>) {
    const ctrl = e.ctrlKey || e.metaKey;
    const plain = !ctrl && !e.altKey && !e.shiftKey;
    const k = e.key;
    const told = !!hover || !!note;
    hide();
    const step = !plain
      ? 0
      : k === "ArrowDown"
        ? 1
        : k === "ArrowUp"
          ? -1
          : k === "PageDown"
            ? 8
            : k === "PageUp"
              ? -8
              : 0;
    // Arrows wrap around. A page stops at either end.
    const walk = (from: number, size: number) =>
      Math.abs(step) === 1 ? (from + step + size) % size : Math.max(0, Math.min(size - 1, from + step));
    if (menu) {
      if (step) setMenu({ ...menu, index: walk(menu.index, menu.items.length) });
      else if (plain && (k === "Enter" || k === "Tab")) fix(menu.items[menu.index]);
      else setMenu(null);
      if (step || k === "Enter" || k === "Tab" || k === "Escape") return true;
    }
    if (rows && view) {
      if (step) {
        setPick({ typed: view.typed, index: walk(index, rows.length) });
        return true;
      }
      if (plain && (k === "Enter" || k === "Tab")) {
        accept(rows[index]);
        return true;
      }
      if (k === "Escape") {
        close();
        return true;
      }
      // The character still gets typed, after the item it commits.
      if (k.length === 1 && !ctrl && !e.altKey) {
        if (rows[index].item.commit?.includes(k)) accept(rows[index]);
        return false;
      }
      if (k !== "Backspace") close();
    }
    if (k === "Escape") {
      // Suggestions that were asked for but have not arrived are no longer wanted either.
      close();
      setHelping(false);
      setHelp(null);
      if (told || help) return true;
    }
    const command = commandOf(e);
    if (command === "parameterHints") setHelping(true);
    else if (command === "suggest") complete(undefined, true);
    else if (command === "definition") void definition();
    else if (command === "rename") void rename();
    else if (command === "quickFix") void fixes();
    else if (command === "format") void format();
    else return false;
    return true;
  }
  return {
    id,
    enabled: !!service,
    service,
    problems,
    marks,
    hover,
    note,
    help,
    menu,
    renaming,
    rows,
    index,
    detail: detail && detail.item === item ? detail.value : undefined,
    key,
    typed,
    erased,
    close,
    hide,
    dismiss,
    pointer,
    leave,
    stay: () => window.clearTimeout(timer.current),
    /** Scrolling takes the text away from under a pointer's popup. */
    scrolled() {
      if (!shown.current?.keyboard) hide();
    },
    /** Shows what is known about a place without the pointer. */
    explain(position: number) {
      hide();
      if (service) inspect(position, true);
    },
    click(event: MouseEvent<HTMLTextAreaElement>) {
      const node = event.currentTarget;
      if ((event.ctrlKey || event.metaKey) && node.selectionStart === node.selectionEnd)
        void definition();
    },
    accept,
    fix,
    renameTo,
    stopRenaming,
  };
}

export function LanguageLayer({
  language,
  input,
  starts,
  path,
  at,
  quiet,
}: {
  language: ReturnType<typeof useLanguage>;
  input: RefObject<HTMLTextAreaElement | null>;
  starts: number[];
  path: string;
  /** The caret. */
  at: number;
  /** Another widget has the reader's attention. */
  quiet: boolean;
}) {
  const { hover, note, help, menu, renaming, rows, index, id } = language;
  const place = { input, starts };
  return (
    <>
      {hover && !rows && !menu && !quiet && (
        <Popup
          {...place}
          at={hover.start}
          above
          className="we-hover"
          role="tooltip"
          onMouseDown={(e) => e.preventDefault()}
          onPointerEnter={language.stay}
          onPointerLeave={language.leave}
        >
          <Quick problems={hover.problems} value={hover.value} path={path} />
        </Popup>
      )}
      {help && !menu && (
        <Popup
          {...place}
          at={at}
          above
          className="we-hover we-help"
          onMouseDown={(e) => e.preventDefault()}
        >
          <Signature help={help} path={path} />
        </Popup>
      )}
      {rows && (
        <Popup {...place} at={rows[index].from} inset={27} lead className="we-suggest">
          <Suggestions
            id={id}
            rows={rows}
            index={index}
            detail={language.detail}
            path={path}
            accept={language.accept}
          />
        </Popup>
      )}
      {menu && (
        <Popup {...place} at={menu.at} className="we-suggest">
          <Fixes id={id} items={menu.items} index={menu.index} apply={language.fix} />
        </Popup>
      )}
      {renaming && (
        <Popup {...place} at={renaming.start} className="we-rename">
          <NameField name={renaming.name} submit={language.renameTo} stop={language.stopRenaming} />
        </Popup>
      )}
      {note && (
        <Popup {...place} at={note.at} above className="we-hover we-note">
          {note.message}
        </Popup>
      )}
    </>
  );
}
