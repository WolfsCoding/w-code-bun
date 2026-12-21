import { useEffect, useRef } from "react";
import * as monaco from "monaco-editor";

type Theme = "dark" | "light" | "midnight";

const workerFor: Record<string, string> = {
  typescript: "ts",
  javascript: "ts",
  json: "json",
  css: "css",
  scss: "css",
  less: "css",
  html: "html",
  handlebars: "html",
  razor: "html",
};

// Workers are the files buildEditor() emits; they must sit next to the bundle that contains this module.
self.MonacoEnvironment ??= {
  getWorker: (_id, label) =>
    new Worker(new URL(`./${workerFor[label] ?? "editor"}.worker.js`, import.meta.url)),
};

const { typescript } = monaco.languages;
for (const defaults of [typescript.typescriptDefaults, typescript.javascriptDefaults]) {
  defaults.setCompilerOptions({
    target: typescript.ScriptTarget.ESNext,
    module: typescript.ModuleKind.ESNext,
    moduleResolution: typescript.ModuleResolutionKind.NodeJs,
    jsx: typescript.JsxEmit.Preserve,
    allowJs: true,
    allowNonTsExtensions: true,
  });
  // Only open files are known to the worker, so semantic errors would be mostly false "cannot find module".
  defaults.setDiagnosticsOptions({ noSemanticValidation: true });
  defaults.setEagerModelSync(true);
}

const dark = {
  comment: "8b949e",
  keyword: "569cd6",
  type: "4ec9b0",
  string: "ce9178",
  number: "b5cea8",
  regexp: "7ee787",
  tag: "7ee787",
};
const palettes = {
  dark: {
    base: "vs-dark",
    ...dark,
    bg: "#1f1f1f",
    fg: "#d4d4d4",
    line: "#292929",
    selection: "#276782dd",
    cursor: "#BBBEBF",
    lineNumber: "#858889",
    lineNumberActive: "#BBBEBF",
    guide: "#8384854D",
    guideActive: "#838485",
    widget: "#202122",
    widgetBorder: "#2A2B2C",
  },
  midnight: {
    base: "vs-dark",
    ...dark,
    bg: "#191A1C",
    fg: "#DFE1E5",
    line: "#34363A",
    selection: "#35578480",
    cursor: "#75AAFF",
    lineNumber: "#A8ADBD",
    lineNumberActive: "#DFE1E5",
    guide: "#8384854D",
    guideActive: "#838485",
    widget: "#2B2D30",
    widgetBorder: "#393B40",
  },
  light: {
    base: "vs",
    comment: "6e7781",
    keyword: "cf222e",
    type: "0550ae",
    string: "0a3069",
    number: "0550ae",
    regexp: "116329",
    tag: "116329",
    bg: "#FFFFFF",
    fg: "#202020",
    line: "#EAEAEA",
    selection: "#0069CC40",
    cursor: "#202020",
    lineNumber: "#606060",
    lineNumberActive: "#202020",
    guide: "#E4E5E6",
    guideActive: "#BBBBBB",
    widget: "#FAFAFD",
    widgetBorder: "#E4E5E6",
  },
} as const;

for (const [name, p] of Object.entries(palettes)) {
  monaco.editor.defineTheme(`w-${name}`, {
    base: p.base,
    inherit: true,
    rules: [
      { token: "", foreground: p.fg.slice(1) },
      ...(name === "dark"
        ? [
            { token: "identifier", foreground: "9cdcfe" },
            { token: "type.identifier", foreground: "4ec9b0" },
          ]
        : []),
      { token: "comment", foreground: p.comment },
      { token: "keyword", foreground: p.keyword },
      { token: "type", foreground: p.type },
      { token: "string", foreground: p.string },
      { token: "number", foreground: p.number },
      { token: "regexp", foreground: p.regexp },
      { token: "tag", foreground: p.tag },
      { token: "attribute.name", foreground: p.type },
      { token: "delimiter", foreground: p.fg.slice(1) },
    ],
    colors: {
      "editor.background": p.bg,
      "editor.foreground": p.fg,
      "editor.lineHighlightBackground": "#00000000",
      "editor.lineHighlightBorder": p.line,
      "editor.selectionBackground": p.selection,
      "editorCursor.foreground": p.cursor,
      "editorLineNumber.foreground": p.lineNumber,
      "editorLineNumber.activeForeground": p.lineNumberActive,
      "editorIndentGuide.background1": p.guide,
      "editorIndentGuide.activeBackground1": p.guideActive,
      "editorWidget.background": p.widget,
      "editorWidget.border": p.widgetBorder,
      "editorSuggestWidget.background": p.widget,
      "editorSuggestWidget.border": p.widgetBorder,
      "scrollbar.shadow": "#00000000",
    },
  });
}

// Models hold text and undo history, so they live outside React and survive tab switches and remounts.
const viewStates = new WeakMap<monaco.editor.ITextModel, monaco.editor.ICodeEditorViewState>();
let mounted: monaco.editor.IStandaloneCodeEditor | null = null;

function rememberView(editor: monaco.editor.IStandaloneCodeEditor) {
  const model = editor.getModel();
  const state = editor.saveViewState();
  if (model && state) viewStates.set(model, state);
}

/** Drop a file's buffer and undo history. Call when its tab closes, or the next open shows the old buffer. */
export function closeFile(path: string) {
  monaco.editor.getModel(monaco.Uri.file(path))?.dispose();
}

/** Run a built-in action from host UI, e.g. 'editor.action.gotoLine' or 'actions.find'. */
export function revealLine(line: number) {
  mounted?.setPosition({ lineNumber: line, column: 1 });
  mounted?.revealLineInCenter(line);
  mounted?.focus();
}
export function runEditorAction(id: string) {
  mounted?.focus();
  mounted?.trigger("host", id, null);
}

export function Editor({
  path,
  value,
  onChange,
  onSave,
  onCursor,
  theme,
  fontSize,
  wordWrap,
}: {
  path: string;
  value: string;
  onChange: (text: string) => void;
  onSave: () => void;
  onCursor: (line: number, column: number) => void;
  theme: Theme;
  fontSize: number;
  wordWrap: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const shownPath = useRef<string | null>(null);
  const applyingExternal = useRef(false);
  const handlers = useRef({ onChange, onSave, onCursor });

  useEffect(() => {
    handlers.current = { onChange, onSave, onCursor };
  });

  useEffect(() => {
    const editor = monaco.editor.create(host.current!, {
      model: null,
      automaticLayout: true,
      fontFamily:
        "Consolas, ui-monospace, 'SF Mono', Menlo, 'Cascadia Mono', 'DejaVu Sans Mono', monospace",
      lineHeight: 1.67,
      tabSize: 2,
      lineNumbersMinChars: 6,
      padding: { top: 0, bottom: 8 },
      minimap: { enabled: false },
      stickyScroll: { enabled: false },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      overviewRulerBorder: false,
      fixedOverflowWidgets: true,
      bracketPairColorization: { enabled: true },
      guides: { indentation: true, bracketPairs: false },
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
    });
    editorRef.current = mounted = editor;

    editor.onDidChangeModelContent(() => {
      if (!applyingExternal.current) handlers.current.onChange(editor.getValue());
    });
    editor.onDidChangeCursorPosition((e) =>
      handlers.current.onCursor(e.position.lineNumber, e.position.column),
    );
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => handlers.current.onSave());

    return () => {
      rememberView(editor);
      editor.dispose();
      editorRef.current = shownPath.current = null;
      if (mounted === editor) mounted = null;
    };
  }, []);

  useEffect(() => {
    const editor = editorRef.current!;
    if (shownPath.current !== path) {
      // Switching files: an existing buffer always wins over `value`, so unsaved edits and undo survive.
      rememberView(editor);
      const uri = monaco.Uri.file(path);
      const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(value, undefined, uri);
      editor.setModel(model);
      const state = viewStates.get(model);
      if (state) editor.restoreViewState(state);
      editor.focus();
      shownPath.current = path;
      const position = editor.getPosition();
      if (position) handlers.current.onCursor(position.lineNumber, position.column);
      return;
    }
    // Same file, new `value` that the editor did not produce: the host reloaded it. Apply as one undoable edit.
    const model = editor.getModel()!;
    if (value === model.getValue()) return;
    applyingExternal.current = true;
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: value }], () => null);
    applyingExternal.current = false;
  }, [path, value]);

  useEffect(() => {
    monaco.editor.setTheme(`w-${theme}`);
  }, [theme]);

  useEffect(() => {
    editorRef.current!.updateOptions({ fontSize, wordWrap: wordWrap ? "on" : "off" });
  }, [fontSize, wordWrap]);

  return (
    <div
      ref={host}
      style={{ width: "100%", height: "100%", minWidth: 0, minHeight: 0, overflow: "hidden" }}
    />
  );
}
