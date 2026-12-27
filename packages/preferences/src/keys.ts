import {
  applies,
  match,
  normalKey,
  pressed,
  rulesOf,
  type Bindings,
  type Command,
  type KeyContext,
  type Match,
} from "./keymap";

// The keymap of the page. The workbench sets it, and the parts that handle keys ask it what a key
// press means.
let bindings: Bindings = {};
let state: () => KeyContext = () => ({});
let waiting = "";
const seen = new WeakMap<Event, Match | undefined>();

/** `context` holds what the page cannot tell from the element with focus. */
export function setKeymap(next: Bindings, context: () => KeyContext) {
  bindings = next;
  state = context;
}

const mac = typeof navigator !== "undefined" && navigator.platform.startsWith("Mac");
function contextOf(target: EventTarget | null): KeyContext {
  const within = (selector: string) => target instanceof Element && !!target.closest(selector);
  const composer = target instanceof Element && target.closest(".composer .cm-content");
  const terminalFocus = within(".xterm");
  const { terminalSelection, ...rest } = state();
  const previewFocus = within(".wb-browser");
  const inputFocus = within("input, textarea, select, [contenteditable=true]");
  return {
    ...rest,
    isWeb: !rest.isDesktop,
    isMac: mac,
    inputFocus,
    editableFocus: inputFocus && !terminalFocus,
    turnRunning: rest.threadRunning,
    previewFocus,
    get previewOpen() {
      return previewFocus || !!document.querySelector(".wb-browser");
    },
    editorTextFocus: within(".we-input"),
    editorFocus: within(".we-editor"),
    editorPaneFocus: within(".editor-pane"),
    composerFocus: !!composer,
    composerEmpty: !!composer && (composer as Element & { value?: string }).value === "",
    terminalFocus,
    terminalSelection: terminalFocus && !!terminalSelection,
  };
}

/** Project actions are resolved only against the actions of the selected project. */
export function matchesAction(event: KeyboardEvent, shortcut: string, when?: string) {
  const key = normalKey(shortcut);
  return !!key && pressed(event).includes(key) && applies(when, contextOf(event.target));
}

function find(event: KeyboardEvent, saved: Bindings, prefix?: string) {
  const { target } = event;
  if (
    event.isComposing ||
    (!mac && event.getModifierState("AltGraph")) ||
    (target instanceof Element && target.closest("[data-recording]"))
  )
    return;
  const context = contextOf(target);
  // On a Mac the shell keeps Control. Only Command and Ctrl+` belong to the app.
  if (mac && context.terminalFocus && event.ctrlKey && !event.metaKey && event.code !== "Backquote")
    return;
  return match(saved, pressed(event), context, prefix);
}
function resolve(event: KeyboardEvent) {
  if (!seen.has(event)) seen.set(event, find(event, bindings, waiting));
  return seen.get(event);
}

/** The command a key press runs, if any. */
export function commandOf(event: KeyboardEvent | { nativeEvent: KeyboardEvent }): Command | undefined {
  const found = resolve("nativeEvent" in event ? event.nativeEvent : event);
  return found && "command" in found ? found.command : undefined;
}

/** Commands the browser runs by itself, under the shortcuts they start with. */
const native: readonly Command[] = ["cut", "copy", "paste", "selectAll", "undo", "redo"];

function runNative(command: Command) {
  if (command === "paste")
    void navigator.clipboard
      .readText()
      .then((text) => document.execCommand("insertText", false, text))
      .catch(() => {});
  else document.execCommand(command);
}

/** Listens before everything else, for what no single part of the workbench can handle. */
export function installKeymap() {
  window.addEventListener(
    "keydown",
    (event) => {
      if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
      const prefix = waiting;
      const found = resolve(event);
      waiting = found && "prefix" in found ? found.prefix : "";
      // The second key of a two-part shortcut never means anything else.
      if (waiting || (prefix && !found)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (!found) {
        // The browser has its own idea of keys like Ctrl+F once a shortcut has moved away.
        if (find(event, {}) && !contextOf(event.target).terminalFocus) event.preventDefault();
        return;
      }
      if (!("command" in found) || !native.includes(found.command)) return;
      const { command } = found;
      const { target } = event;
      // The code editor and the message box keep their own undo history. The message box also
      // draws only the lines in view, so the browser could not select all of it.
      const { editorTextFocus, composerFocus } = contextOf(target);
      const history = command === "undo" || command === "redo";
      if ((history && editorTextFocus) || ((history || command === "selectAll") && composerFocus))
        return;
      if (rulesOf({}, command).some(({ key }) => pressed(event).includes(normalKey(key)!))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      runNative(command);
    },
    true,
  );
  window.addEventListener("blur", () => (waiting = ""));
}

/** The shortcut to show for a command, or "" when it has none. */
export const shownKey = (id: Command, saved = bindings) =>
  rulesOf(saved, id).find((rule) => rule.when !== "false")?.key ?? "";
/** The same shortcut as `aria-keyshortcuts` writes it. */
export const ariaKey = (id: Command) => shownKey(id).replaceAll("Ctrl", "Control") || undefined;
