// Follows workspaceFocus.ts of T3 Code.
import { commandOf } from "../../../packages/preferences/keys";

const workbench =
  ".threadbar, .editor-pane, .wb-browser, .issues-page, .pulls, .panel-view, .chat-log, .composer, .term-panel";
const settings = ".pref-nav, .pref-main";
const areas = `${workbench}, ${settings}`;
/** Where an area starts when nothing in it had the focus yet, before its first control. */
const starts =
  '[aria-current="page"], .we-input, .wb-keys, .cm-content, .xterm-helper-textarea, [role="searchbox"]';
const controls =
  'button, a[href], input, textarea, select, [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

const usable = (element: HTMLElement) => element.checkVisibility() && !element.matches(":disabled");

/** Lets F6 and Shift+F6 go around the parts of the window. Each one keeps the control that had the focus. */
export function installAreas() {
  const left = new WeakMap<Element, HTMLElement>();
  let last: Element | undefined;
  window.addEventListener("focusin", ({ target }) => {
    const area = target instanceof HTMLElement && target.closest(areas);
    if (!area) return;
    if (target !== area) left.set(area, target);
    last = area;
  });
  function enter(area: HTMLElement) {
    const before = left.get(area);
    const find = (selector: string) => [...area.querySelectorAll<HTMLElement>(selector)].find(usable);
    // The conversation takes the focus itself, so that the arrow keys scroll it.
    const first = area.matches(".chat-log") ? undefined : (find(starts) ?? find(controls));
    const target = before && area.contains(before) && usable(before) ? before : (first ?? area);
    if (target === area) area.tabIndex = -1;
    target.focus({ preventScroll: target === area });
  }
  window.addEventListener(
    "keydown",
    (e) => {
      const command = commandOf(e);
      if (command !== "nextArea" && command !== "previousArea") return;
      e.preventDefault();
      e.stopPropagation();
      const dialog = document.querySelector("dialog:modal");
      if (dialog && !dialog.matches(".pref-modal")) return;
      if (document.querySelector(":popover-open:not([role=tooltip])")) return;
      const shown = [
        ...(dialog ?? document).querySelectorAll<HTMLElement>(dialog ? settings : workbench),
      ].filter((area) => area.checkVisibility());
      if (!shown.length) return;
      const at = shown.indexOf((document.activeElement?.closest(areas) ?? last) as HTMLElement);
      const by = command === "nextArea" ? 1 : -1;
      enter(shown[at < 0 ? (by === 1 ? 0 : shown.length - 1) : (at + by + shown.length) % shown.length]);
    },
    true,
  );
}
