/** Whether nothing but the conversation can want this key. Escape also closes menus and dialogs. */
export const stops = (e: KeyboardEvent) =>
  !e.repeat &&
  !e.defaultPrevented &&
  (e.target === document.body || (e.target instanceof Element && !!e.target.closest(".agent-chat"))) &&
  !document.querySelector("dialog[open], :popover-open:not([role=tooltip])");
