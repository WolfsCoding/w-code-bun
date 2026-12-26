import { Language, defineLanguageFacet, languageDataProp, syntaxTree } from "@codemirror/language";
import type { ChangeSpec, EditorState, Extension, Line, Range, Transaction } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { Strikethrough, TaskList, parser } from "@lezer/markdown";

const data = defineLanguageFacet();
// Indented text, tags and a line of dashes under a sentence are ordinary in a prompt.
const markdown = new Language(
  data,
  parser.configure([
    Strikethrough,
    TaskList,
    {
      remove: ["HTMLBlock", "HTMLTag", "SetextHeading", "IndentedCode", "LinkReference"],
      props: [languageDataProp.add((type) => (type.isTop ? data : undefined))],
    },
  ]),
  [],
  "markdown",
);

/** Emphasis as people mean it, not in globs like `src/*.ts, lib/*` or names like `__init__`. */
export function isEmphasis(text: string, before: string, after: string) {
  const mark = /^([*_~])\1*/.exec(text)![0];
  const inner = text.slice(mark.length, -mark.length);
  return (
    !/[\w/\\.]$/.test(before) &&
    !/^[\w/\\]/.test(after) &&
    !/^[./\\]|[/\\]$/.test(inner) &&
    !(mark === "__" && /^\w+$/.test(inner))
  );
}

class Glyph extends WidgetType {
  constructor(readonly kind: "bullet" | "rule" | "done" | "open") {
    super();
  }
  eq(other: Glyph) {
    return other.kind === this.kind;
  }
  toDOM(view: EditorView) {
    const node = document.createElement("span");
    node.className = "chat-md-" + this.kind;
    if (this.kind === "bullet") node.textContent = "•";
    if (this.kind === "done" || this.kind === "open") {
      node.classList.add("chat-md-task");
      node.onmousedown = (event) => {
        event.preventDefault();
        const at = view.posAtDOM(node);
        const insert = this.kind === "done" ? "[ ]" : "[x]";
        view.dispatch({ changes: { from: at, to: at + 3, insert }, userEvent: "input" });
      };
    }
    return node;
  }
  ignoreEvent() {
    return this.kind === "done" || this.kind === "open";
  }
}
const glyph = (kind: Glyph["kind"]) => Decoration.replace({ widget: new Glyph(kind) });
const hidden = Decoration.replace({});
const styled = (name: string) => Decoration.mark({ class: "chat-md-" + name });
const lineOf = (name: string) => Decoration.line({ class: "chat-md-" + name });
const styles: Record<string, Decoration> = {
  Emphasis: styled("italic"),
  StrongEmphasis: styled("bold"),
  Strikethrough: styled("strike"),
  InlineCode: styled("code"),
};
const marker = styled("marker");

/** Markers disappear, except around the cursor. The text itself never changes. */
function decorate(view: EditorView): DecorationSet {
  const { state } = view;
  const { doc } = state;
  const cursors = view.hasFocus ? state.selection.ranges : [];
  const near = (from: number, to: number) => cursors.some((r) => r.from <= to && r.to >= from);
  const found: Range<Decoration>[] = [];
  const hide = (from: number, to: number) => to > from && found.push(hidden.range(from, to));
  for (const { from, to } of view.visibleRanges) {
    const eachLine = (start: number, end: number, run: (line: Line) => void) => {
      for (let at = Math.max(start, from); at <= Math.min(end, to);) {
        const line = doc.lineAt(at);
        run(line);
        at = line.to + 1;
      }
    };
    syntaxTree(state).iterate({
      from,
      to,
      enter(ref) {
        const { name } = ref;
        // Mentions are links, and their chips draw themselves.
        if (name === "Link" || name === "Image") return false;
        if (styles[name]) {
          const { firstChild, lastChild } = ref.node;
          if (!firstChild || !lastChild || firstChild.to > lastChild.from) return;
          if (
            name !== "InlineCode" &&
            !isEmphasis(
              doc.sliceString(ref.from, ref.to),
              doc.sliceString(Math.max(0, ref.from - 1), ref.from),
              doc.sliceString(ref.to, ref.to + 1),
            )
          )
            return;
          found.push(styles[name].range(ref.from, ref.to));
          if (near(ref.from, ref.to)) return;
          hide(firstChild.from, firstChild.to);
          hide(lastChild.from, lastChild.to);
        } else if (name.startsWith("ATXHeading")) {
          const line = doc.lineAt(ref.from);
          const text = /^#+[ \t]+(?=\S)/.exec(doc.sliceString(ref.from, line.to));
          if (!text) return;
          found.push(lineOf("heading").range(line.from));
          if (!near(line.from, line.to)) hide(ref.from, ref.from + text[0].length);
        } else if (name === "HorizontalRule") {
          if (!near(ref.from, ref.to)) found.push(glyph("rule").range(ref.from, ref.to));
        } else if (name === "Blockquote") {
          if (ref.node.parent?.name !== "Blockquote")
            eachLine(ref.from, ref.to, (line) => found.push(lineOf("quote").range(line.from)));
        } else if (name === "QuoteMark") {
          const line = doc.lineAt(ref.from);
          const space = doc.sliceString(ref.to, ref.to + 1) === " " ? 1 : 0;
          if (!near(line.from, line.to)) hide(ref.from, ref.to + space);
        } else if (name === "ListMark") {
          if (ref.node.nextSibling?.name === "Task") {
            if (!near(ref.from, ref.to)) hide(ref.from, ref.node.nextSibling.from);
          } else if (ref.node.parent?.parent?.name === "OrderedList" || near(ref.from, ref.to))
            found.push(marker.range(ref.from, ref.to));
          else found.push(glyph("bullet").range(ref.from, ref.to));
        } else if (name === "TaskMarker") {
          if (!near(ref.from, ref.to)) {
            const done = /x/i.test(doc.sliceString(ref.from, ref.to));
            found.push(glyph(done ? "done" : "open").range(ref.from, ref.to));
          }
        } else if (name === "FencedCode") {
          const open = near(ref.from, ref.to);
          const [first, last] = [doc.lineAt(ref.from).number, doc.lineAt(ref.to).number];
          eachLine(ref.from, ref.to, (line) => {
            found.push(lineOf("block").range(line.from));
            if (line.number === first) found.push(lineOf("block-first").range(line.from));
            if (line.number === last) found.push(lineOf("block-last").range(line.from));
          });
          for (const mark of ref.node.getChildren("CodeMark"))
            if (open) found.push(marker.range(mark.from, mark.to));
            else hide(mark.from, mark.to);
          for (const info of ref.node.getChildren("CodeInfo"))
            found.push(marker.range(info.from, info.to));
          return false;
        }
      },
    });
  }
  return Decoration.set(found, true);
}

const live = ViewPlugin.fromClass(
  class {
    shown: DecorationSet;
    constructor(view: EditorView) {
      this.shown = decorate(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.focusChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      )
        this.shown = decorate(update.view);
    }
  },
  { decorations: (plugin) => plugin.shown },
);

/** The fenced code block around a position, from its first to its last line. */
function blockAt(state: EditorState, at: number) {
  for (
    let node: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(state).resolveInner(at, -1);
    node;
    node = node.parent
  )
    if (node.name === "FencedCode") {
      const marks = node.getChildren("CodeMark");
      const first = state.doc.lineAt(node.from);
      const last = marks.length > 1 ? state.doc.lineAt(marks[1].from) : undefined;
      return { first, last, fence: state.doc.sliceString(marks[0].from, marks[0].to) };
    }
}

/**
 * Whether Enter adds a line here although it would send elsewhere: inside a code block, and
 * right behind its closing fence if that was just `typed`.
 */
export function takesEnter(state: EditorState, typed: boolean) {
  const { main } = state.selection;
  const block = blockAt(state, main.head);
  if (!block) return false;
  const { number } = state.doc.lineAt(main.head);
  return block.last?.number === number ? typed && main.empty : true;
}

type Target = { state: EditorState; dispatch: (change: Transaction) => void };
const itemPattern = /^((?:[ \t]*>[ \t]?)*)([ \t]*)(?:([-*+])|(\d{1,9})([.)]))[ \t]+(\[[ xX]\][ \t]+)?/;
const quotePattern = /^(?:[ \t]*>[ \t]?)+/;
const width = (item: RegExpExecArray) => (item[3] ? 2 : item[4].length + 2);

/** A new line that goes on with the list, quote or code block it is in, or leaves an empty one. */
export function continueBlock(view: Target) {
  const { state } = view;
  const { head, empty } = state.selection.main;
  const { doc } = state;
  const change = (from: number, to: number, insert: string) => {
    view.dispatch(
      state.update({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        scrollIntoView: true,
        userEvent: "input",
      }),
    );
    return true;
  };
  if (!empty) return false;
  const line = doc.lineAt(head);
  const block = blockAt(state, head);
  if (block) {
    const { first, last, fence } = block;
    if (line.number === last?.number) return false;
    const blank = (number: number) => number > first.number && !doc.line(number).text.trim();
    if (blank(line.number) && blank(line.number - 1)) {
      const from = doc.line(line.number - 1).from;
      if (!last) return change(from, line.to, fence + "\n");
      // Drops the blank lines and goes on below the block.
      if (last.number === line.number + 1) return change(from, last.to, last.text + "\n");
    }
    return change(head, head, "\n" + /^[ \t]*/.exec(line.text.slice(0, head - line.from))![0]);
  }
  const item = itemPattern.exec(line.text);
  const quote = quotePattern.exec(line.text)?.[0] ?? "";
  const prefix = item?.[0] ?? quote;
  if (!prefix || head < line.from + prefix.length) return false;
  if (!line.text.slice(prefix.length).trim()) {
    if (item && item[2]) return indentBlock(view, -1);
    return change(line.from, line.to, item ? item[1] : "");
  }
  const next = item
    ? item[1] + item[2] + (item[3] ?? Number(item[4]) + 1 + item[5]) + " " + (item[6] ? "[ ] " : "")
    : quote;
  return change(head, head, "\n" + next);
}

/** Moves list items or lines of code in or out. False where Tab should move the focus. */
export function indentBlock(view: Target, by: -1 | 1) {
  const { state } = view;
  const { from, to, empty } = state.selection.main;
  const { doc } = state;
  const block = blockAt(state, from);
  if (block && by > 0 && empty) {
    view.dispatch(state.update(state.replaceSelection("  "), { userEvent: "input" }));
    return true;
  }
  const lines: Line[] = [];
  for (let at = from; at <= to; at = lines.at(-1)!.to + 1) lines.push(doc.lineAt(at));
  const changes = lines.flatMap((line): ChangeSpec[] => {
    const item = block ? null : itemPattern.exec(line.text);
    if (!block && !item) return [];
    if (block && (line.number === block.first.number || line.number === block.last?.number)) return [];
    const start = line.from + (item ? item[1].length : 0);
    const size = item ? width(item) : 2;
    if (by > 0) return [{ from: start, insert: " ".repeat(size) }];
    const space = item ? item[2] : /^[ \t]*/.exec(line.text)![0];
    return [{ from: start, to: start + (space[0] === "\t" ? 1 : Math.min(size, space.length)) }];
  });
  if (!changes.length) return !!block;
  view.dispatch(state.update({ changes, userEvent: "input" }));
  return true;
}

const closing = new Map(
  ["**", "__", "``", "~~", "()", "[]", "{}", "<>", "''", '""', "“”", "„“", "«»"].map(
    ([open, close]) => [open, close] as const,
  ),
);
/** Typing a Markdown marker, a quote or a bracket over a selection puts it around the text. */
const wrap = EditorView.inputHandler.of((view, from, to, text) => {
  const close = closing.get(text);
  if (from === to || !close || blockAt(view.state, from)) return false;
  view.dispatch({
    changes: [
      { from, insert: text },
      { from: to, insert: close },
    ],
    selection: { anchor: from + 1, head: to + 1 },
    userEvent: "input",
  });
  return true;
});

export const liveMarkdown: Extension = [markdown, live, wrap];
