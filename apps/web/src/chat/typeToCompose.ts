const takesKeys =
  "input, textarea, select, [contenteditable=true], button, a[href], summary, audio[controls], " +
  "video[controls], iframe, [role=application], [role=button], [role=checkbox], [role=menuitem], " +
  "[role=option], [role=radio], [role=switch], [role=tab], [role=textbox]";

/**
 * Whether a key press belongs in the message box although nothing has the focus: a character, or
 * Ctrl+V. After T3 Code's composerFocusRedirect.ts. Space still scrolls the conversation.
 */
export function startsMessage(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return false;
  const { target } = e;
  if (!(target instanceof Element) || target.closest(takesKeys)) return false;
  if (target !== document.body && !target.closest(".agent-chat")) return false;
  if (document.querySelector("dialog[open], .overlay, :popover-open:not([role=tooltip])")) return false;
  const modified = e.ctrlKey || e.metaKey || e.altKey;
  if (pastes(e)) return true;
  // AltGr types characters such as "@" and reports Ctrl and Alt.
  return [...e.key].length === 1 && e.key !== " " && (!modified || e.getModifierState("AltGraph"));
}
export const pastes = (e: KeyboardEvent) => (e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyV";
