import { holds, parseWhen } from "./when";

/** A shortcut and the condition it needs. `key` is "Ctrl+Shift+E", or two of those with a space. */
export type Rule = { key: string; when?: string };
type Entry = { title: string; group: string; rules: Rule[] };

const outsideTerminal = "!terminalFocus";
const inText = "editorTextFocus";
const inTerminal = "terminalFocus";
const entry = (group: string, title: string, when: string | undefined, ...keys: (string | Rule)[]) => ({
  title,
  group,
  rules: keys.map((key): Rule => (typeof key === "string" ? { key, ...(when && { when }) } : key)),
});
const app = (title: string, ...keys: (string | Rule)[]) =>
  entry("Navigation", title, outsideTerminal, ...keys);
const thread = (title: string, ...keys: (string | Rule)[]) =>
  entry("Threads", title, outsideTerminal, ...keys);
const edit = (title: string, ...keys: (string | Rule)[]) =>
  entry("Clipboard & undo", title, outsideTerminal, ...keys);
const editor = (title: string, ...keys: (string | Rule)[]) => entry("Editor", title, inText, ...keys);
const terminal = (title: string, ...keys: (string | Rule)[]) =>
  entry("Terminal", title, inTerminal, ...keys);
const preview = (title: string, ...keys: string[]) =>
  entry("Preview & diff", title, "previewFocus", ...keys);
const jump = (n: number) =>
  thread("Go to thread " + n, { key: "Ctrl+" + n, when: "isDesktop && !terminalFocus" });
const focusGroup = (n: number) =>
  editor("Focus editor group " + n, { key: "Ctrl+" + n, when: "editorPaneFocus && !isDesktop" });

/** Everything a shortcut can run, with the shortcuts it starts with. */
export const commands = {
  settings: app("Open settings", "Ctrl+,"),
  palette: app(
    "Command palette",
    "Ctrl+Shift+P",
    { key: "F1" },
    { key: "Ctrl+K", when: "!terminalFocus && !editorTextFocus" },
  ),
  quickOpen: app("Go to file", "Ctrl+P"),
  goToLine: app("Go to line", "Ctrl+G"),
  back: app("Back", { key: "Ctrl+[", when: "!terminalFocus && !editorTextFocus" }),
  forward: app("Forward", { key: "Ctrl+]", when: "!terminalFocus && !editorTextFocus" }),
  reopenTab: app("Reopen closed tab", "Ctrl+Shift+T"),
  sidebar: app("Toggle thread sidebar", "Ctrl+B"),
  panel: app("Toggle side panel", "Ctrl+Alt+B"),
  explorer: app("File explorer", "Ctrl+Shift+E"),
  hiddenFiles: app("Toggle hidden files", "Ctrl+Alt+H"),
  search: app("Search project", "Ctrl+Shift+F"),
  replaceInFiles: app("Replace in files", "Ctrl+Shift+H"),
  changes: app("Source control", "Ctrl+Shift+G"),
  extensions: app("Extensions", "Ctrl+Shift+X"),
  usage: app("Usage", "Ctrl+U"),
  // Without a condition, so it works wherever a broken style sheet leaves the focus.
  customCss: app("Turn custom CSS on or off", { key: "Ctrl+Alt+Shift+C" }),
  conversation: app("Conversation"),
  pulls: app("Pull requests"),
  issues: app("Issues"),
  browser: app("Toggle browser", "Ctrl+Shift+J"),
  connect: app("W Connect"),
  devices: app("Devices"),
  openIn: app("Open file or project in editor"),
  copyIssueLink: app("Copy issue link", "Ctrl+Shift+C"),
  // Some browsers keep F6 for their own toolbars.
  nextArea: app("Focus next area", { key: "F6" }, { key: "Ctrl+F6" }),
  previousArea: app("Focus previous area", { key: "Shift+F6" }, { key: "Ctrl+Shift+F6" }),
  maximizePanel: app("Maximize or restore side panel", "Ctrl+Alt+Shift+B"),
  theme: app("Change theme", "Ctrl+Alt+A"),
  cycleAppearance: app("Switch between system, light and dark", "Ctrl+Alt+Shift+A"),

  newThread: thread("New thread", "Ctrl+N", "Ctrl+Shift+O"),
  newThreadWithoutProject: thread("New thread without a project", "Ctrl+Alt+N"),
  addProject: thread("Add project", "Ctrl+O"),
  worktrees: thread("Manage worktrees", {
    key: "Ctrl+Shift+L",
    when: "!terminalFocus && !editorFocus",
  }),
  switchThread: thread("Switch thread"),
  recentThread: thread("Recent threads: next"),
  previousRecentThread: thread("Recent threads: previous"),
  nextThread: thread("Next thread", "Ctrl+Shift+]", {
    key: "Ctrl+Tab",
    when: "isDesktop && !terminalFocus",
  }),
  previousThread: thread("Previous thread", "Ctrl+Shift+[", {
    key: "Ctrl+Shift+Tab",
    when: "isDesktop && !terminalFocus",
  }),
  previousTurn: thread("Previous turn"),
  nextTurn: thread("Next turn"),
  settleThread: thread("Settle or restore thread", "Ctrl+Shift+S"),
  pinThread: thread("Pin or unpin thread", "Ctrl+Alt+Shift+P"),
  toggleRead: thread("Mark thread read or unread"),
  stopThread: thread("Stop agent", {
    key: "Escape",
    when: "threadRunning && !terminalFocus && (!inputFocus || composerEmpty)",
  }),
  undoThread: thread("Undo last thread change", { key: "Ctrl+Z", when: "!inputFocus" }),
  thread1: jump(1),
  thread2: jump(2),
  thread3: jump(3),
  thread4: jump(4),
  thread5: jump(5),
  thread6: jump(6),
  thread7: jump(7),
  thread8: jump(8),
  thread9: jump(9),
  model: entry("Composer", "Choose model", outsideTerminal, "Ctrl+Shift+M"),
  effortDown: entry("Composer", "Lower effort", outsideTerminal, "Ctrl+Shift+,"),
  effortUp: entry("Composer", "Raise effort", outsideTerminal, "Ctrl+Shift+."),
  chooseEffort: entry("Composer", "Choose effort", outsideTerminal, "Ctrl+Alt+R"),
  permissions: entry("Composer", "Choose permissions", outsideTerminal, "Ctrl+Shift+A"),
  stash: entry("Composer", "Stash prompt, or restore it when empty", "composerFocus", "Ctrl+S"),
  sendQueued: entry("Composer", "Send first queued message now", undefined, {
    key: "Ctrl+Shift+Enter",
    when: "!terminalFocus && !editorTextFocus",
  }),
  editQueued: entry("Composer", "Edit last queued message", "composerFocus", "Alt+ArrowUp"),
  // T3 Code has these on Ctrl+Shift, where W Code opens Extensions, Source control and Worktrees.
  chooseWorkspace: entry("Composer", "Choose workspace", outsideTerminal, "Ctrl+Alt+X"),
  chooseBranch: entry("Composer", "Choose branch", outsideTerminal, "Ctrl+Alt+G"),
  previousWorktree: entry("Composer", "Use previous worktree", outsideTerminal, "Ctrl+Alt+L"),

  cut: edit("Cut", "Ctrl+X"),
  copy: edit("Copy", "Ctrl+C"),
  paste: edit("Paste", "Ctrl+V"),
  selectAll: edit("Select all", "Ctrl+A"),
  undo: edit("Undo", { key: "Ctrl+Z", when: "inputFocus && !terminalFocus" }),
  redo: edit("Redo", "Ctrl+Y", "Ctrl+Shift+Z"),

  save: entry("Editor", "Save file", "!terminalFocus && !composerFocus", "Ctrl+S"),
  closeEditor: editor("Close editor", { key: "Ctrl+W", when: "editorPaneFocus" }),
  splitEditor: editor("Split editor right", { key: "Ctrl+\\", when: "editorPaneFocus" }),
  nextEditor: editor("Next editor", { key: "Ctrl+Tab", when: "editorPaneFocus && !isDesktop" }),
  previousEditor: editor("Previous editor", {
    key: "Ctrl+Shift+Tab",
    when: "editorPaneFocus && !isDesktop",
  }),
  find: entry("Editor", "Find", "!terminalFocus && !previewFocus", "Ctrl+F"),
  replace: editor("Replace", "Ctrl+H"),
  findNext: editor("Find next", { key: "F3", when: "editorFocus" }),
  findPrevious: editor("Find previous", { key: "Shift+F3", when: "editorFocus" }),
  findCase: editor("Find: match case", { key: "Alt+C", when: "editorFocus" }),
  findWord: editor("Find: match whole word", { key: "Alt+W", when: "editorFocus" }),
  findRegex: editor("Find: use regular expression", { key: "Alt+R", when: "editorFocus" }),
  findSelection: editor("Find: in selection", { key: "Alt+L", when: "editorFocus" }),
  findPreserveCase: editor("Replace: preserve case", { key: "Alt+P", when: "editorFocus" }),
  selectNext: editor("Select next match", "Ctrl+D"),
  comment: editor("Toggle line comment", "Ctrl+/"),
  indent: editor("Indent line", "Ctrl+]"),
  outdent: editor("Outdent line", "Ctrl+["),
  lineBelow: editor("Insert line below", "Ctrl+Enter"),
  lineAbove: editor("Insert line above", "Ctrl+Shift+Enter"),
  deleteLine: editor("Delete line", "Ctrl+Shift+K"),
  moveLineUp: editor("Move line up", "Alt+ArrowUp"),
  moveLineDown: editor("Move line down", "Alt+ArrowDown"),
  copyLineUp: editor("Copy line up", "Alt+Shift+ArrowUp"),
  copyLineDown: editor("Copy line down", "Alt+Shift+ArrowDown"),
  suggest: editor("Show suggestions", "Ctrl+Space"),
  parameterHints: editor("Show parameter help", "Ctrl+Shift+Space"),
  showHover: editor("Show type information", "Ctrl+K Ctrl+I"),
  definition: editor("Go to definition", "F12"),
  rename: editor("Rename symbol", "F2"),
  quickFix: editor("Quick fix", "Ctrl+."),
  format: editor("Format file", "Alt+Shift+F"),
  nextProblem: editor("Next problem", "F8"),
  previousProblem: editor("Previous problem", "Shift+F8"),
  tabFocus: editor("Toggle Tab moves focus", "Ctrl+M"),
  group1: focusGroup(1),
  group2: focusGroup(2),
  group3: focusGroup(3),
  group4: focusGroup(4),
  group5: focusGroup(5),
  group6: focusGroup(6),
  group7: focusGroup(7),
  group8: focusGroup(8),
  group9: focusGroup(9),

  terminal: terminal("Toggle terminal", { key: "Ctrl+J" }, { key: "Ctrl+`" }),
  newTerminal: terminal("New terminal", { key: "Ctrl+Shift+`" }, "Ctrl+N"),
  splitTerminalRight: terminal("Split terminal right", "Ctrl+D"),
  splitTerminalDown: terminal("Split terminal down", "Ctrl+Shift+D"),
  closeTerminal: terminal("Close terminal", "Ctrl+W"),
  nextTerminal: terminal("Next terminal", "Ctrl+Alt+]", {
    key: "Ctrl+Shift+]",
    when: "terminalFocus && isMac",
  }),
  previousTerminal: terminal("Previous terminal", "Ctrl+Alt+[", {
    key: "Ctrl+Shift+[",
    when: "terminalFocus && isMac",
  }),
  copyTerminal: terminal("Copy from terminal", "Ctrl+Shift+C", {
    key: "Ctrl+C",
    when: "terminalFocus && terminalSelection",
  }),
  pasteTerminal: terminal("Paste into terminal", "Ctrl+V", "Ctrl+Shift+V"),
  selectAllTerminal: terminal("Select all in terminal", "Ctrl+Shift+A", {
    key: "Ctrl+A",
    when: "terminalFocus && isMac",
  }),
  // Ctrl+F belongs to the shell, where it moves the cursor or turns a page.
  findTerminal: terminal("Find in terminal", "Ctrl+Shift+F", {
    key: "Ctrl+F",
    when: "terminalFocus && isMac",
  }),
  scrollTerminalTop: terminal("Scroll terminal to top", "Ctrl+Shift+Home"),
  scrollTerminalBottom: terminal("Scroll terminal to bottom", "Ctrl+Shift+End"),
  previewRefresh: preview("Refresh preview", "Ctrl+R", "F5"),
  previewHardRefresh: preview(
    "Refresh preview without cache",
    "Ctrl+Shift+R",
    "Ctrl+F5",
    "Shift+F5",
    "Ctrl+Shift+F5",
  ),
  previewFocusUrl: preview("Focus address bar", "Ctrl+L"),
  previewNew: preview("New browser tab", "Ctrl+T"),
  previewClose: preview("Close browser tab", "Ctrl+W"),
  previewBack: preview("Browser back", "Alt+ArrowLeft"),
  previewForward: preview("Browser forward", "Alt+ArrowRight"),
  previewFind: preview("Find in preview", "Ctrl+F"),
  previewZoomIn: preview("Zoom in", "Ctrl+=", "Ctrl++"),
  previewZoomOut: preview("Zoom out", "Ctrl+-"),
  previewResetZoom: preview("Reset zoom", "Ctrl+0"),
} satisfies Record<string, Entry>;
export type Command = keyof typeof commands;
export const commandIds = Object.keys(commands) as Command[];
export const isCommand = (id: string): id is Command => Object.hasOwn(commands, id);

/** What a condition can ask about, with how the settings describe it. */
export const conditions = {
  inputFocus: "A text field, the editor or the terminal has focus",
  editorTextFocus: "The code editor's text has focus",
  editorFocus: "The code editor or its find box has focus",
  editorPaneFocus: "The editor area, with its tabs, has focus",
  composerFocus: "The message box has focus",
  composerEmpty: "The message box has focus and holds no text",
  terminalFocus: "The terminal has focus",
  terminalSelection: "Text is selected in the focused terminal",
  terminalOpen: "The terminal is open",
  previewOpen: "The browser preview is open",
  previewFocus: "The browser preview has focus",
  editableFocus: "A text field has focus",
  turnRunning: "The current turn is running",
  threadOpen: "A thread is selected",
  threadRunning: "The agent of the thread is working",
  editorOpen: "A file is open",
  diffOpen: "A diff is open",
  isDesktop: "W Code runs as the desktop app",
  isWeb: "W Code runs in the browser",
  isMac: "W Code runs on a Mac",
};
export type KeyContext = Partial<Record<keyof typeof conditions, boolean>>;

/** Changed commands. A bare string is one shortcut under the command's own condition, "" is none. */
export type Bindings = Partial<Record<Command, string | Rule[]>>;

export function rulesOf(bindings: Bindings, id: Command): Rule[] {
  const saved = bindings[id];
  if (saved === undefined) return commands[id].rules;
  if (typeof saved !== "string") return saved;
  return saved ? [{ ...commands[id].rules[0], key: saved }] : [];
}

// A key reports the character Shift types, so "Ctrl+Shift+{" is a way to write "Ctrl+Shift+[".
const unshifted: Record<string, string> = Object.fromEntries(
  Array.from('!@#$%^&*()~_{}|:"<>?', (key, i) => [key, "1234567890`-[]\\;',./"[i]]),
);
const order = ["Ctrl", "Alt", "Shift"];
const normals = new Map<string, string | undefined>();
/** One spelling for every way to write a shortcut, or undefined when `text` is not one. */
export function normalKey(text: string) {
  if (!normals.has(text)) normals.set(text, normalize(text));
  return normals.get(text);
}
function normalize(text: string) {
  const parts = text.trim().split(/\s+/);
  if (parts.length > 2) return;
  const normal = parts.map((part) => {
    // The key itself can be "+".
    const plus = part === "+" || part.endsWith("++");
    const names = (plus ? part.slice(0, -1) : part).split("+").filter(Boolean);
    const key = plus ? "+" : names.pop();
    if (!key || order.includes(key) || names.some((name) => !order.includes(name))) return;
    const base = names.includes("Shift") ? (unshifted[key] ?? key) : key;
    return [...order.filter((name) => names.includes(name)), base.toLowerCase()].join("+");
  });
  return normal.every(Boolean) ? normal.join(" ") : undefined;
}

export type Press = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> & {
  code?: string;
};
const modifiers = ["Shift", "Control", "Meta", "Alt", "AltGraph", "Dead", "Process", "Unidentified"];
/** How a pressed key is written, or "" while only modifiers are down. */
export function chord({ key, ctrlKey, metaKey, altKey, shiftKey }: Press) {
  if (modifiers.includes(key)) return "";
  return [
    ctrlKey || metaKey ? "Ctrl" : "",
    altKey ? "Alt" : "",
    shiftKey ? "Shift" : "",
    key === " " ? "Space" : key.length === 1 ? key.toUpperCase() : key,
  ]
    .filter(Boolean)
    .join("+");
}

const places: Record<string, string> = {
  ...{ Backquote: "`", BracketLeft: "[", BracketRight: "]" },
  ...{ Comma: ",", Period: "." },
};
/** The ways a key press can be meant, best first. Layouts move or hide the US punctuation keys. */
export function pressed(event: Press) {
  // Spreading an event copies nothing, as its fields are getters.
  const { code = "", key, shiftKey, altKey, ctrlKey, metaKey } = event;
  const held = { shiftKey, altKey, ctrlKey, metaKey };
  // A Cyrillic, Greek or Hebrew layout has no key that types "F".
  const foreign = key.length === 1 && /(?!\p{Script=Latin})\p{L}/u.test(key);
  const place =
    code === "Backquote" || shiftKey || altKey || foreign
      ? (places[code] ??
        (shiftKey || altKey ? /^Digit(\d)$/.exec(code)?.[1] : undefined) ??
        (altKey || foreign ? /^Key(\w)$/.exec(code)?.[1] : undefined))
      : undefined;
  // "/" needs Shift on many layouts and still means Ctrl+/.
  const symbol = shiftKey && key.length === 1 && key.toLowerCase() === key.toUpperCase() && key !== " ";
  return [
    chord(event),
    place ? chord({ ...held, key: place }) : "",
    symbol ? chord({ ...held, key, shiftKey: false }) : "",
  ].flatMap((text) => (text && normalKey(text)) || []);
}

const parsed = new Map<string, ReturnType<typeof parseWhen>>();
export function applies(when: string | undefined, context: KeyContext) {
  if (!when) return true;
  if (!parsed.has(when)) parsed.set(when, parseWhen(when));
  const node = parsed.get(when);
  return !!node && holds(node, context);
}
/** Whether a shortcut types text, so that text fields keep it. */
export const isPlain = (key: string) => !/^(Ctrl|Alt)\+|^(Shift\+)?(F\d+|Escape)( |$)/.test(key);

export type Match = { command: Command } | { prefix: string };
/**
 * What a key press runs. A changed command wins over the starting ones, the last changed one
 * first. `prefix` is the first half of a two-part shortcut that is already down.
 */
export function match(
  bindings: Bindings,
  keys: readonly string[],
  context: KeyContext,
  prefix = "",
): Match | undefined {
  const changed = Object.keys(bindings).filter(isCommand).reverse();
  const ids = [...changed, ...commandIds.filter((id) => !changed.includes(id))];
  for (const key of keys) {
    const wanted = prefix ? prefix + " " + key : key;
    for (const command of ids)
      for (const rule of rulesOf(bindings, command)) {
        const normal = normalKey(rule.key);
        if (!normal || (normal !== wanted && !normal.startsWith(wanted + " "))) continue;
        if (context.inputFocus && isPlain(rule.key)) continue;
        if (applies(rule.when, context)) return normal === wanted ? { command } : { prefix: wanted };
      }
  }
}

/** The other commands whose shortcut `rule` shares while both conditions can hold. */
export function conflicts(bindings: Bindings, id: Command | undefined, rule: Rule) {
  const key = normalKey(rule.key);
  if (!key) return [];
  return commandIds.filter(
    (other) =>
      other !== id &&
      rulesOf(bindings, other).some((saved) => {
        const taken = normalKey(saved.key);
        return (
          taken &&
          (taken === key || taken.startsWith(key + " ") || key.startsWith(taken + " ")) &&
          canMeet(rule.when, saved.when)
        );
      }),
  );
}
/** Whether some state of the workbench satisfies both conditions. */
function canMeet(a: string | undefined, b: string | undefined) {
  if (a === "false" || b === "false") return false;
  const names = [...new Set(((a ?? "") + " " + (b ?? "")).match(/[A-Za-z_][\w.-]*/g) ?? [])].filter(
    (name) => name !== "true" && name !== "false",
  );
  if (names.length > 12) return true;
  for (let bits = 0; bits < 2 ** names.length; bits++) {
    const on = Object.fromEntries(names.map((name, i) => [name, !!(bits & (1 << i))])) as KeyContext;
    if (!possible(on)) continue;
    if (applies(a, on) && applies(b, on)) return true;
  }
  return false;
}
// Focus is in one place at a time, and in a text field whenever it is in one of these.
function possible(on: KeyContext) {
  const { inputFocus, terminalFocus, editorTextFocus, editorFocus, editorPaneFocus, composerFocus } = on;
  const editing = editorTextFocus || editorFocus || editorPaneFocus;
  return !(
    (on.isWeb !== undefined && on.isWeb === on.isDesktop) ||
    (on.previewFocus && (on.previewOpen === false || terminalFocus || editing || composerFocus)) ||
    (on.turnRunning !== undefined &&
      on.threadRunning !== undefined &&
      on.turnRunning !== on.threadRunning) ||
    (terminalFocus && (editing || composerFocus)) ||
    (composerFocus && editing) ||
    (editorTextFocus && (editorFocus === false || editorPaneFocus === false)) ||
    (editorFocus && editorPaneFocus === false) ||
    (inputFocus === false && (terminalFocus || editorTextFocus || composerFocus)) ||
    (on.terminalSelection && terminalFocus === false)
  );
}

const plainText = /^[^\0-\x1f\x7f]*$/;
/** Whether saved bindings came from this app's settings, for the host that stores them. */
export function validBindings(value: unknown): value is Bindings {
  const key = (text: unknown) => typeof text === "string" && text.length <= 60 && plainText.test(text);
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([id, saved]) =>
        isCommand(id) &&
        (typeof saved === "string"
          ? key(saved) && (!saved || !!normalKey(saved))
          : Array.isArray(saved) &&
            saved.length <= 20 &&
            saved.every((rule: unknown) => {
              if (!rule || typeof rule !== "object") return false;
              const { key: text, when, ...rest } = rule as Record<string, unknown>;
              return (
                !Object.keys(rest).length &&
                key(text) &&
                !!normalKey(text as string) &&
                (when === undefined ||
                  (typeof when === "string" && when.length <= 256 && !!parseWhen(when)))
              );
            })),
    )
  );
}

export function parseBindings(text: string): Bindings {
  const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!validBindings(parsed))
    throw Error("Expected command IDs mapped to shortcuts or lists of { key, when } rules.");
  return parsed;
}
