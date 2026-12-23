/**
 * Once the reader has used a page, the browser lets it take the focus back at any time, and it
 * would get what they type elsewhere. While they are elsewhere this returns the focus and calls
 * `stolen`. They are back when the mouse is over the page's box, or on the way with Tab.
 */
export function guardFocus(frame: HTMLIFrameElement, stolen: () => void) {
  const box = frame.parentElement!;
  let last: HTMLElement | undefined;
  let away = false;
  const inside = () => document.activeElement === frame;
  function leave(left: boolean) {
    away = left && !inside();
    // No event tells that the mouse is over a page. One that ignores the mouse leaves it to its box.
    frame.style.pointerEvents = left ? "none" : "";
  }
  const entered = () => {
    if (!inside() || !away) return;
    // The browser is still moving the focus and would undo a change made here.
    setTimeout(() => {
      window.focus();
      last?.focus({ preventScroll: true });
      stolen();
    });
  };
  const focused = ({ target }: FocusEvent) => {
    if (!(target instanceof HTMLElement) || target === frame) return;
    last = target;
    leave(true);
  };
  const typed = ({ key }: KeyboardEvent) => leave(key !== "Tab");
  const moved = ({ target }: PointerEvent) => leave(!box.contains(target as Node));
  leave(true);
  window.addEventListener("blur", entered);
  document.addEventListener("focusin", focused, true);
  document.addEventListener("keydown", typed, true);
  document.addEventListener("pointermove", moved, true);
  return () => {
    window.removeEventListener("blur", entered);
    document.removeEventListener("focusin", focused, true);
    document.removeEventListener("keydown", typed, true);
    document.removeEventListener("pointermove", moved, true);
  };
}
