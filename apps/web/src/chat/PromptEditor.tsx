import { useImperativeHandle, useLayoutEffect, useRef, type Ref } from "react";
import { history, isolateHistory, redo, selectAll, standardKeymap, undo } from "@codemirror/commands";
import { Annotation, Compartment, EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap, placeholder as hint } from "@codemirror/view";
import { commandOf } from "@w-code/preferences/keys";
import { continueBlock, indentBlock, liveMarkdown, takesEnter } from "./liveMarkdown";
import { mentionChips } from "./mentionChips";
import { mentionType } from "./mentions";

export type PromptHandle = {
  focus: () => void;
  /** The text on screen, with the line breaks the offsets here count. */
  readonly text: string;
  readonly cursor: number;
  /** Whether the cursor is on the first or the last line, as they wrap on screen. */
  atEdge: (edge: "start" | "end") => boolean;
  /** Whether Enter goes on with a code block instead of sending. */
  takesEnter: () => boolean;
  /** Replaces a part of the text as one undo step and leaves the cursor behind it. */
  replace: (from: number, to: number, text: string) => void;
  /** Replaces the selection. */
  insert: (text: string) => void;
};
type Props = {
  ref?: Ref<PromptHandle>;
  value: string;
  /** The name assistive technology reads. It stays as it was first given. */
  label: string;
  readOnly: boolean;
  placeholder: string;
  /** A whole message that Tab would put in. It stands in for the placeholder. */
  suggestion?: string;
  /** Shows Markdown as it reads and helps with lists and code blocks. */
  rich: boolean;
  onChange: (text: string, cursor: number) => void;
  onSelect: (cursor: number) => void;
  onBlur: () => void;
  /** Both return true when they dealt with the event. */
  onKeyDown: (event: KeyboardEvent) => boolean;
  onPaste: (event: ClipboardEvent) => boolean;
};

const external = Annotation.define<true>();

/** The part of `before` that has to change for it to read `after`. */
function difference(before: string, after: string) {
  const shorter = Math.min(before.length, after.length);
  let from = 0;
  while (from < shorter && before[from] === after[from]) from++;
  let end = 0;
  while (end < shorter - from && before.at(-1 - end) === after.at(-1 - end)) end++;
  return { from, to: before.length - end, insert: after.slice(from, after.length - end) };
}

function newline(view: EditorView) {
  view.dispatch(view.state.replaceSelection("\n"), { scrollIntoView: true, userEvent: "input" });
  return true;
}

function ghost(placeholder: string, suggestion?: string) {
  if (!suggestion) return hint(placeholder);
  const node = () => {
    const text = document.createElement("span");
    text.append(suggestion, Object.assign(document.createElement("kbd"), { textContent: "Tab" }));
    return text;
  };
  const label = `Suggested: ${suggestion} Press Tab to use it.`;
  return [hint(node), EditorView.contentAttributes.of({ "aria-placeholder": label })];
}

/**
 * The message box. It edits plain Markdown text, which is exactly what the draft holds and the
 * agent gets. What it shows differently is decoration.
 */
export function PromptEditor(props: Props) {
  const { value, placeholder, suggestion, rich, readOnly } = props;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const latest = useRef(props);
  latest.current = props;
  // What the box last reported or was given, so its own change coming back is not a new one.
  const shown = useRef(value);
  const placeholders = useRef(new Compartment());
  const markdown = useRef(new Compartment());
  const locked = useRef(new Compartment());
  /** Whether the last change was typed, not pasted, recalled or restored. */
  const typed = useRef(false);

  useLayoutEffect(() => {
    const lineBreak = (view: EditorView) =>
      (latest.current.rich && continueBlock(view)) || newline(view);
    const emptyCopy = (_: Event, view: EditorView) => view.state.selection.main.empty;
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        selection: { anchor: EditorState.create({ doc: value }).doc.length },
        extensions: [
          history(),
          EditorView.lineWrapping,
          mentionChips,
          placeholders.current.of(ghost(placeholder, suggestion)),
          markdown.current.of(rich ? liveMarkdown : []),
          locked.current.of(EditorState.readOnly.of(readOnly)),
          EditorView.contentAttributes.of({
            "aria-label": props.label,
            "aria-autocomplete": "list",
            spellcheck: "true",
          }),
          Prec.highest(
            EditorView.domEventHandlers({
              keydown(event, view) {
                if (event.isComposing || event.keyCode === 229) return false;
                const command = commandOf(event);
                if (command === "undo") return undo(view) || true;
                if (command === "redo") return redo(view) || true;
                if (command === "selectAll") return selectAll(view);
                return latest.current.onKeyDown(event);
              },
              paste: (event) => latest.current.onPaste(event),
              // Files and mentions are the composer's. Text drops into the prompt as usual.
              drop: ({ dataTransfer: data }) =>
                !!data && (data.files.length > 0 || data.types.includes(mentionType)),
              copy: emptyCopy,
              cut: emptyCopy,
              blur: () => latest.current.onBlur(),
            }),
          ),
          keymap.of([
            {
              key: "Enter",
              run: lineBreak,
              shift: lineBreak,
            },
            {
              key: "Tab",
              run: (view) => latest.current.rich && indentBlock(view, 1),
              shift: (view) => latest.current.rich && indentBlock(view, -1),
            },
            ...standardKeymap,
          ]),
          EditorView.updateListener.of((update) => {
            const { head } = update.state.selection.main;
            if (update.docChanged)
              typed.current = update.transactions.some((tr) => tr.isUserEvent("input.type"));
            if (update.docChanged && !update.transactions.some((tr) => tr.annotation(external))) {
              shown.current = update.state.doc.toString();
              latest.current.onChange(shown.current, head);
            } else if (update.selectionSet) latest.current.onSelect(head);
          }),
        ],
      }),
    });
    // The box reads like the text field it is to page scripts, which cannot see hidden markup.
    Object.defineProperty(editor.contentDOM, "value", { get: () => editor.state.doc.toString() });
    view.current = editor;
    return () => editor.destroy();
  }, []);

  useLayoutEffect(() => {
    const editor = view.current!;
    if (value === shown.current) return;
    shown.current = value;
    const { doc } = editor.state;
    const changes = difference(doc.toString(), value.replace(/\r\n?/g, "\n"));
    editor.dispatch({
      changes,
      selection: { anchor: changes.from + changes.insert.length },
      annotations: [external.of(true), isolateHistory.of("full")],
      scrollIntoView: true,
    });
  }, [value]);
  useLayoutEffect(() => {
    view.current!.dispatch({
      effects: placeholders.current.reconfigure(ghost(placeholder, suggestion)),
    });
  }, [placeholder, suggestion]);
  useLayoutEffect(() => {
    view.current!.dispatch({ effects: markdown.current.reconfigure(rich ? liveMarkdown : []) });
  }, [rich]);
  useLayoutEffect(() => {
    view.current!.dispatch({
      effects: locked.current.reconfigure(EditorState.readOnly.of(readOnly)),
    });
  }, [readOnly]);

  useImperativeHandle(
    props.ref,
    () => {
      const replace = (from: number, to: number, text: string) =>
        view.current!.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length },
          annotations: isolateHistory.of("full"),
          scrollIntoView: true,
        });
      return {
        focus: () => view.current!.focus(),
        get text() {
          return view.current!.state.doc.toString();
        },
        get cursor() {
          return view.current!.state.selection.main.head;
        },
        atEdge(edge) {
          const editor = view.current!;
          const { head } = editor.state.selection.main;
          const at = editor.coordsAtPos(head);
          const end = editor.coordsAtPos(edge === "start" ? 0 : editor.state.doc.length);
          // Lines wrap, so only the position on screen tells the first and the last one.
          return !!at && !!end && Math.abs(at.top - end.top) < 4;
        },
        takesEnter: () => latest.current.rich && takesEnter(view.current!.state, typed.current),
        replace,
        insert(text) {
          const { from, to } = view.current!.state.selection.main;
          replace(from, to, text);
        },
      };
    },
    [],
  );
  return <div ref={host} className="prompt-editor" />;
}
