import type { KeyboardEvent } from "react";

/** The thread whose row, or a button on it, has the focus. */
export const focusedThread = () =>
  document.activeElement?.closest<HTMLElement>(".tb-row")?.dataset.thread;

const headingOf = (from: Element | null | undefined) =>
  from?.closest(".tb-section")?.querySelector<HTMLElement>(".tb-toggle");

/** The keys of the thread list. `renaming` is the thread whose title is being typed. */
export function listKeys(
  e: KeyboardEvent<HTMLElement>,
  renaming: string | undefined,
  rename: (id: string) => void,
) {
  const list = e.currentTarget;
  const target = e.target as HTMLElement;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing) return;
  if (renaming) {
    // The row's button comes back once the title is saved or left alone.
    if (e.key === "Enter" || e.key === "Escape")
      requestAnimationFrame(() =>
        list.querySelector<HTMLElement>(`[data-thread="${renaming}"] .tb-open`)?.focus(),
      );
    return;
  }
  const thread = focusedThread();
  if (e.key === "F2" && thread) {
    e.preventDefault();
    return rename(thread);
  }
  const all = [...list.querySelectorAll<HTMLElement>(".tb-toggle, .tb-open")].filter((item) =>
    item.checkVisibility(),
  );
  const at = all.indexOf(target);
  if (at < 0) return;
  const open = target.getAttribute("aria-expanded");
  const next = {
    Home: () => all[0],
    End: () => all.at(-1),
    ArrowUp: () => all[at - 1],
    ArrowDown: () => all[at + 1],
    ArrowRight: () => (open === "false" ? target.click() : undefined),
    // An open group folds. From anything else it goes to the heading above.
    ArrowLeft: () =>
      open === "true"
        ? target.click()
        : headingOf(open ? target.closest(".tb-section")?.parentElement : target),
  }[e.key];
  if (!next) return;
  e.preventDefault();
  (next() || undefined)?.focus();
}
